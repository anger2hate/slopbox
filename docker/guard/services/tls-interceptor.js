/*
 * Transparent TLS interceptor — see docs/guard-services/README.md.
 *
 * Terminates the agent's TLS as a server and re-dials the real origin as a client.
 * Allowlisted hosts get fake -> real-key swapped (keyed on SNI/host); everything
 * else is piped raw. bin/entrypoint.sh REDIRECTs 80/443 here; destination recovers via SNI
 * (and SO_ORIGINAL_DST where available). Per-SNI leaf certs are minted by ca-signer.js
 * from the box CA; the client half trusts the system CA bundle.
 *
 * The allowlisted path feeds the decrypted socket into a plain Node http.Server forwarded
 * by http-proxy-middleware — we do not hand-frame HTTP (the DeepInfra 400 bug in the
 * archive was caused by exactly that).
 */

import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'

import {createProxyMiddleware} from 'http-proxy-middleware'

import {createCaSigner} from '../util/ca-signer.js'
import {emit} from '../util/logger.js'
import {
  allowsHostPort,
  buildNetworkLookup,
  resolveDialAddress
} from '../lib/network-policy.js'

// Log one JSONL line per event (logs/tls.log + stdout) so swap/connection failures stay visible.
function log(fields) {
  emit('tls', fields)
}

const TLS_SERVER_PORT = Number(process.env.TLS_SERVER_PORT || 8443) // 443 REDIRECT
const HTTP_SERVER_PORT = Number(process.env.HTTP_SERVER_PORT || 8080) // 80  REDIRECT

/* Built once at startup from the allowlisted services (resolved from local.yaml by the
   runner and shipped in the sealed payload); maps a service's upstream hostname to
   {name, key, fake} so an intercepted flow can swap the fake for the real key. */
let hostLookup = new Map() // hostname (lowercased) -> {name, key, fake}
let networkLookup = new Map() // exact hostname -> allowed TCP port set
let signer = null // CA signer that mints per-SNI leaf certs (null until CA material arrives)
let egressMode = 'on' // 'on' | 'off' — when 'off', non-allowlisted hosts are refused (no raw pipe out the guard's egress)

function buildHostLookup(services) {
  const map = new Map()
  for (const service of services ?? []) {
    if (!service || typeof service.hostname !== 'string' || typeof service.key !== 'string') continue
    map.set(service.hostname.toLowerCase(), {
      name: service.name,
      key: service.key,
      fake: typeof service.fake === 'string' ? service.fake : null
    })
  }
  return map
}

// Return the swap target for a hostname or null; injectable lookup keeps resolution pure/testable.
function swapFor(hostname, lookup = hostLookup) {
  return lookup.get(String(hostname).toLowerCase()) ?? null
}

// Ordered 443 selection: credential swapping wins, then exact network admission in off mode.
export function selectTlsPath(hostname, port, {
  services = hostLookup,
  network = networkLookup,
  mode = egressMode
} = {}) {
  if (swapFor(hostname, services)) return 'api_proxy'
  if (mode === 'off' && allowsHostPort(hostname, port, network)) return 'network'
  return mode === 'off' ? 'denied' : 'raw'
}

// Port 80 keeps its legacy redirect in on mode; off mode admits only exact network Host:80.
export function selectHttpPath(hostname, {
  network = networkLookup,
  mode = egressMode
} = {}) {
  if (mode !== 'off') return 'redirect'
  return allowsHostPort(hostname, 80, network) ? 'network' : 'denied'
}

// Stub for SO_ORIGINAL_DST recovery (Node lacks it); SNI suffices — port 80 301s onto TLS.
function originalDst(_socket) {
  return {host: null, port: null}
}

/* Parse an HTTP/1.1 request head (up to \r\n\r\n); returns -1 until the delimiter is present.
   Only the port-80 redirect path still hand-parses a head (to read Host); the allowlisted
   443 path lets Node's http server do the parsing. */
function findHeadEnd(buf) {
  const idx = buf.indexOf('\r\n\r\n')
  return idx === -1 ? -1 : idx + 4
}

// Swap fake for the real key in the Authorization header; return {value, replaced}.
function swapSecret(value, service) {
  if (typeof value !== 'string' || !service.fake || service.fake === service.key) {
    return {value, replaced: false}
  }
  const text = value.split(service.fake).join(service.key)
  return {value: text, replaced: text !== value}
}

/* Forward an allowlisted request through http-proxy-middleware. The target is the real
   upstream origin (changeOrigin rewrites Host), and proxyReq swaps the agent's fake
   Authorization secret for the real key. Proxy-keyed on the request's Host header, which on
   the decrypted TLS socket is exactly the SNI host the agent dialed. */
let allowlistProxy = null
function buildAllowlistProxy() {
  return createProxyMiddleware({
    changeOrigin: true,
    router: (req) => {
      const host = String(req.headers.host ?? '').split(':')[0]
      const service = swapFor(host)
      if (!service) {
        // Should not happen (only allowlisted sockets are fed to the http server); fail loudly.
        return 'https://' + host
      }
      return `https://${service.hostname ?? host}`
    },
    on: {
      proxyReq: (proxyReq, req) => {
        const host = String(req.headers.host ?? '').split(':')[0]
        const service = swapFor(host)
        if (!service) return
        const header = proxyReq.getHeader('authorization') // read the agent's header (could be array)
        const raw = Array.isArray(header) ? header.join(', ') : String(header ?? '')
        const {value, replaced} = swapSecret(raw, service)
        proxyReq.setHeader('authorization', value)
        log({
          event: 'tls-rewrite',
          host: service.name,
          replaced,
          error: replaced ? undefined : 'fake not found in Authorization header; forwarded as-is'
        })
      },
      proxyRes: (proxyRes, req) => {
        log({event: 'tls-proxy-status', method: req.method, url: req.url, status: proxyRes.statusCode})
      },
      error: (err, req, res) => {
        log({event: 'tls-upstream-error', error: err.message})
        if (res && !res.headersSent && typeof res.writeHead === 'function') {
          res.writeHead(502, {'content-type': 'application/json'})
          res.end(JSON.stringify({error: {message: 'Bad gateway.'}}))
        } else if (res && !res.headersSent) {
          res.end()
        }
      }
    }
  })
}

function bridgeTls(client, upstream, upstreamHost, upstreamPort) {
  upstream.on('error', (err) => {
    log({
      event: 'tls-upstream-error',
      host: upstreamHost,
      port: upstreamPort,
      code: err.code ?? null,
      error: err.message
    })
    client.destroy()
  })
  // Forward FIN as graceful end(), not destroy(), so SSE streams survive client half-close.
  client.on('error', () => upstream.destroy())
  client.on('end', () => upstream.end())
  client.on('close', () => upstream.destroy())
  upstream.on('end', () => client.end())
  upstream.on('close', () => client.destroy())
  upstream.on('secureConnect', () => {
    client.pipe(upstream)
    upstream.pipe(client)
  })
}

async function pipeTls(client, upstreamHost, upstreamPort, networkPath) {
  // Network entries re-resolve A records per connection and dial the selected address directly.
  const address = networkPath ? await resolveDialAddress(upstreamHost) : upstreamHost
  const upstream = tls.connect({
    host: address,
    port: upstreamPort,
    servername: upstreamHost
  })
  bridgeTls(client, upstream, upstreamHost, upstreamPort)
}

async function handleTlsClient(client) {
  client.on('error', () => client.destroy())
  const dest = originalDst(client)
  const upstreamHost = client.servername || dest.host
  const upstreamPort = dest.port || 443
  if (!upstreamHost) {
    log({event: 'tls-intercept', error: 'no upstream host (SNI absent, SO_ORIGINAL_DST unresolved)'})
    client.destroy()
    return
  }

  const path = selectTlsPath(upstreamHost, upstreamPort)
  log({
    event: 'tls-path',
    host: upstreamHost,
    port: upstreamPort,
    path,
    allowlisted: path === 'api_proxy'
  })
  if (path === 'api_proxy') {
    httpServer.emit('connection', client)
    return
  }
  if (path === 'denied') {
    log({event: 'tls-denied', host: upstreamHost, reason: 'egress off, not allowlisted'})
    client.destroy()
    return
  }
  await pipeTls(client, upstreamHost, upstreamPort, path === 'network')
}

function serveTls(tlsPort) {
  const server = tls.createServer({
    SNICallback: (servername, cb) => {
      // Mint a per-SNI leaf cert so the handshake succeeds; refuse cleanly with no CA material.
      if (!signer?.hasMaterial) {
        const err = new Error('no CA material configured')
        log({event: 'tls-sni-error', servername, error: err.message})
        return cb(err)
      }
      const leaf = signer.certFor(servername)
      cb(null, tls.createSecureContext({cert: leaf.cert, key: leaf.key}))
    }
  }, (client) => {
    handleTlsClient(client).catch((err) => {
      log({event: 'tls-network-error', host: client.servername, error: err.message})
      client.destroy()
    })
  })

  server.on('error', (err) => {
    log({event: 'tls-listen-error', port: tlsPort, code: err.code ?? null, error: err.message})
  })

  server.listen(tlsPort, '0.0.0.0', () => {
    log({event: 'tls-listen', port: tlsPort})
  })
}

/* The shared HTTP server that handles every allowlisted (decrypted-TLS) connection. It hands
   each request to the http-proxy-middleware proxy, which dials the real origin and swaps the
   Authorization secret for the real key. Created once at startup; per-connection sockets are
   fed in via httpServer.emit('connection', client). */
const httpServer = http.createServer((req, res) => {
  if (!allowlistProxy) allowlistProxy = buildAllowlistProxy()
  allowlistProxy(req, res)
})

httpServer.on('clientError', (err, socket) => {
  log({event: 'tls-client-error', error: err.message})
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
  else socket.destroy()
})

export function parseHttpHost(head) {
  const value = /^host:[\t ]*([a-z0-9.-]+?)(?::(\d+))?[\t ]*\r?$/im.exec(head)
  if (!value) return null
  const hostname = value[1].toLowerCase().replace(/\.$/, '')
  const port = value[2] === undefined ? 80 : Number(value[2])
  return port === 80 ? hostname : null
}

function bridgePlainHttp(client, upstream, buffered) {
  upstream.on('error', (err) => {
    log({event: 'http-upstream-error', error: err.message})
    client.destroy()
  })
  client.on('error', () => upstream.destroy())
  client.on('end', () => upstream.end())
  client.on('close', () => upstream.destroy())
  upstream.on('end', () => client.end())
  upstream.on('close', () => client.destroy())
  upstream.on('connect', () => {
    // Send every byte already consumed from the agent before resuming the bidirectional pipe.
    upstream.write(buffered)
    client.pipe(upstream)
    upstream.pipe(client)
    client.resume()
  })
}

async function forwardPlainHttp(client, buffered, hostname) {
  const address = await resolveDialAddress(hostname)
  const upstream = net.connect({host: address, port: 80})
  bridgePlainHttp(client, upstream, buffered)
  log({event: 'http-network-forward', host: hostname, address})
}

// Port 80 redirects in on mode and forwards intact original requests for off-mode exceptions.
function servePlainHttp(httpPort) {
  const server = net.createServer((client) => {
    let buf = Buffer.alloc(0)
    client.on('error', () => client.destroy())
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      const end = findHeadEnd(buf)
      if (end === -1) return
      client.pause()
      client.removeListener('data', onData)

      const head = buf.slice(0, end - 4).toString('latin1')
      const hostname = parseHttpHost(head)
      if (!hostname) {
        client.destroy()
        return
      }
      const path = selectHttpPath(hostname)
      if (path === 'network') {
        forwardPlainHttp(client, buf, hostname).catch((err) => {
          log({event: 'http-network-error', host: hostname, error: err.message})
          client.destroy()
        })
        return
      }
      if (path === 'denied') {
        log({event: 'http-denied', host: hostname, reason: 'egress off, not allowlisted'})
        client.destroy()
        return
      }

      client.write(
        'HTTP/1.1 301 Moved Permanently\r\n' +
        `Location: https://${hostname}/\r\n` +
        'Connection: close\r\n' +
        'Content-Length: 0\r\n' +
        '\r\n'
      )
      client.end()
    }
    client.on('data', onData)
  })

  server.on('error', (err) => {
    log({event: 'http-listen-error', port: httpPort, code: err.code ?? null, error: err.message})
  })

  server.listen(httpPort, '0.0.0.0', () => {
    log({event: 'http-listen', port: httpPort})
  })
}

// Start interception with separate credential-swap and no-rewrite network policy tables.
export function startInterceptor({services, ca, egressMode: mode = 'on', networkAllowlist = []}) {
  hostLookup = buildHostLookup(services)
  networkLookup = buildNetworkLookup(networkAllowlist)
  egressMode = mode === 'off' ? 'off' : 'on'

  // Log the resolved allowlist at startup so a missing/malformed service surfaces immediately.
  const entries = [...hostLookup.entries()].map(([hostname, s]) => ({hostname, name: s.name, hasKey: typeof s.key === 'string' && s.key.length > 0}))
  if (egressMode === 'off') {
    log({event: 'tls-egress-off', note: 'egress off — non-allowlisted 80/443 connections are refused (no raw pipe)'})
  }
  if (entries.length === 0) {
    log({event: 'tls-allowlist', count: 0, error: 'no allowlisted services — all 80/443 traffic pipes raw (no credential swap)'})
  } else {
    log({event: 'tls-allowlist', count: entries.length, hosts: entries})
  }
  log({event: 'network-allowlist', count: networkAllowlist.length})

  signer = createCaSigner(ca)
  allowlistProxy = buildAllowlistProxy()
  serveTls(TLS_SERVER_PORT)
  servePlainHttp(HTTP_SERVER_PORT)
}

// Exported for tests: the pure mapping + swap logic, decoupled from the socket plumbing.
export {buildHostLookup, swapFor, swapSecret}
