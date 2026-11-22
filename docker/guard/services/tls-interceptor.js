/*
 * Transparent TLS interceptor — see docs/guard-services/README.md.
 *
 * Terminates the agent's TLS as a server and re-dials the real origin as a client.
 * Allowlisted hosts get proxy_secret -> real-key swapped (keyed on SNI/host); everything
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

// Log one JSONL line per event (logs/tls.log + stdout) so swap/connection failures stay visible.
function log(fields) {
  emit('tls', fields)
}

const TLS_SERVER_PORT = Number(process.env.TLS_SERVER_PORT || 8443) // 443 REDIRECT
const HTTP_SERVER_PORT = Number(process.env.HTTP_SERVER_PORT || 8080) // 80  REDIRECT

/* Built once at startup from the allowlisted services (resolved from config.yaml by the
   runner and shipped in the sealed payload); maps a service's upstream hostname to
   {name, key, proxySecret} so an intercepted flow can swap the fake key for the real one. */
let hostLookup = new Map() // hostname (lowercased) -> {name, key, proxySecret}
let signer = null // CA signer that mints per-SNI leaf certs (null until CA material arrives)
let egressMode = 'on' // 'on' | 'off' — when 'off', non-allowlisted hosts are refused (no raw pipe out the guard's egress)

function buildHostLookup(services) {
  const map = new Map()
  for (const service of services ?? []) {
    if (!service || typeof service.hostname !== 'string' || typeof service.key !== 'string') continue
    map.set(service.hostname.toLowerCase(), {
      name: service.name,
      key: service.key,
      proxySecret: typeof service.proxy_secret === 'string' ? service.proxy_secret : null
    })
  }
  return map
}

// Return the swap target for a hostname or null; injectable lookup keeps resolution pure/testable.
function swapFor(hostname, lookup = hostLookup) {
  return lookup.get(String(hostname).toLowerCase()) ?? null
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

// Swap proxy_secret for the real key in the Authorization header; return {value, replaced}.
function swapSecret(value, service) {
  if (typeof value !== 'string' || !service.proxySecret || service.proxySecret === service.key) {
    return {value, replaced: false}
  }
  const text = value.split(service.proxySecret).join(service.key)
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
          error: replaced ? undefined : 'proxy_secret not found in Authorization header; forwarded as-is'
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
    const dest = originalDst(client)
    const servername = client.servername
    const upstreamHost = servername || dest.host
    const upstreamPort = dest.port || 443

    if (!upstreamHost) {
      log({event: 'tls-intercept', error: 'no upstream host (SNI absent, SO_ORIGINAL_DST unresolved)'})
      client.destroy()
      return
    }

    const service = swapFor(upstreamHost)
    log({
      event: 'tls-path',
      host: upstreamHost,
      port: upstreamPort,
      allowlisted: service != null
    })

    if (service != null) {
      // Allowlisted: feed the decrypted socket into the HTTP proxy server (framing, key swap).
      httpServer.emit('connection', client)
      return
    }

    if (egressMode === 'off') {
      // Egress off + not allowlisted: refuse; a raw pipe would leak egress past FORWARD rules.
      log({event: 'tls-denied', host: upstreamHost, reason: 'egress off, not allowlisted'})
      client.destroy()
      return
    }

    // Non-allowlisted = decrypt+reoriginate too (agent trusts CA): guard sees all 80/443 traffic.
    const upstream = tls.connect({
      host: upstreamHost,
      port: upstreamPort,
      servername: upstreamHost
    }, () => {
      client.pipe(upstream)
      upstream.pipe(client)
    })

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

// Port 80: 301-redirect onto TLS so SNI-recoverable flows land there; read only the Host header.
function servePlainHttp(httpPort) {
  const server = net.createServer((client) => {
    let buf = Buffer.alloc(0)
    const onData = (chunk) => {
      buf = buf.length < 8192 ? Buffer.concat([buf, chunk]) : buf
      const end = findHeadEnd(buf)
      if (end === -1) return
      client.removeListener('data', onData)

      const head = buf.slice(0, end - 4).toString('latin1')
      const host = /^host:\s*([^\r\n]+)/im.exec(head)?.[1]?.trim()
      if (!host) {
        client.destroy()
        return
      }
      const bare = host.replace(/:\d+$/, '')

      if (egressMode === 'off') {
        // Egress off: refuse plain HTTP outright — a 301 onto TLS would keep HTTP reachable.
        log({event: 'http-denied', host: bare, reason: 'egress off, plain HTTP refused'})
        client.destroy()
        return
      }

      client.write(
        'HTTP/1.1 301 Moved Permanently\r\n' +
        `Location: https://${bare}/\r\n` +
        'Connection: close\r\n' +
        'Content-Length: 0\r\n' +
        '\r\n'
      )
      client.destroy()
    }
    client.on('data', onData)
    client.on('error', () => client.destroy())
    client.on('close', () => client.destroy())
  })

  server.on('error', (err) => {
    log({event: 'http-listen-error', port: httpPort, code: err.code ?? null, error: err.message})
  })

  server.listen(httpPort, '0.0.0.0', () => {
    log({event: 'http-listen', port: httpPort})
  })
}

// Start interception: services key SNI + secret swap, ca mints leaves, egressMode gates raw pipes.
export function startInterceptor({services, ca, egressMode: mode = 'on'}) {
  hostLookup = buildHostLookup(services)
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

  signer = createCaSigner(ca)
  allowlistProxy = buildAllowlistProxy()
  serveTls(TLS_SERVER_PORT)
  servePlainHttp(HTTP_SERVER_PORT)
}

// Exported for tests: the pure mapping + swap logic, decoupled from the socket plumbing.
export {buildHostLookup, swapFor, swapSecret}
