/*
 * Transparent TLS interceptor — see docs/guard-services/README.md.
 *
 * Terminates the agent's TLS as a server and re-dials the real origin as a client.
 * Allowlisted hosts get proxy_secret -> real-key swapped (keyed on SNI/host); everything
 * else is piped raw. egress.sh REDIRECTs 80/443 here; destination recovers via SNI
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

import {createCaSigner} from './ca-signer.js'
import {emit} from './logger.js'

// One JSONL line per interceptor event, persisted to logs/tls.log and mirrored to stdout (see logger.js). Used for every swap/connection decision so a silent proxy failure is diagnosable.
function log(fields) {
  emit('tls', fields)
}

const TLS_SERVER_PORT = Number(process.env.TLS_SERVER_PORT || 8443) // 443 REDIRECT
const HTTP_SERVER_PORT = Number(process.env.HTTP_SERVER_PORT || 8080) // 80  REDIRECT

/* Built once at startup from the allowlisted services (resolved from config.yml by the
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
      proxySecret: typeof service.proxySecret === 'string' ? service.proxySecret : null
    })
  }
  return map
}

// Resolve the swap target for a hostname, or null when it is not allowlisted. Accepts an optional lookup map so the pure resolution is testable without mutating the module-level hostLookup.
function swapFor(hostname, lookup = hostLookup) {
  return lookup.get(String(hostname).toLowerCase()) ?? null
}

// Recover the original destination from a REDIRECT'd socket. Node exposes no SO_ORIGINAL_DST directly; this remains a stub so the pure-SNI path is the current recovery (sufficient for 443, and port 80 is 301-redirected onto TLS).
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

// Swap the fake proxy_secret for the real key inside a single header value (the agent's Authorization header). Returns {value, replaced}.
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
      // Mint a per-SNI leaf cert signed by the box's CA so the agent's handshake succeeds; without CA material we refuse cleanly rather than present nothing.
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
      // Allowlisted: terminate the decrypted client socket into the HTTP server, which proxies via http-proxy-middleware (correct framing, credential swap).
      httpServer.emit('connection', client)
      return
    }

    if (egressMode === 'off') {
      // egress off + not allowlisted: no raw pipe. In off mode the raw-pipe fallback would otherwise have the guard re-dial the origin out guard-egress (not subject to FORWARD), leaking egress for hosts the agent must not reach. Refuse.
      log({event: 'tls-denied', host: upstreamHost, reason: 'egress off, not allowlisted'})
      client.destroy()
      return
    }

    // Non-allowlisted host: transparent byte pipe (no termination of the credential).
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
    /* Half-close propagation: a FIN in one direction forwards as a graceful end(), not a hard destroy(), so a slow/long-lived response (SSE token streams) is not severed when the client half-closes its request side after sending the body. */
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

// Port 80 (plain HTTP) — default: 301 redirect onto the TLS path so everything with a recoverable SNI lands there. Read only the Host header to build the Location.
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
        // egress off: refuse plain HTTP outright (no 301 onto TLS, no reachability), matching
        // the HTTPS path's refusal of non-allowlisted hosts. The 301 would otherwise let an
        // agent keep talking HTTP through the guard where HTTPS is correctly blocked.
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

// Entry point called by server.js after it has decrypted the secrets. services is the resolved api_proxy table (array of {name, hostname, key, proxySecret}) the runner ships from config.yml `guard.api_proxy:`; it keys SNI interception and the proxy_secret -> real-key swap. ca is the box CA ({key, cert} PEM) for minting leaf certs. egressMode 'off' refuses non-allowlisted hosts instead of raw-piping them.
export function startInterceptor({services, ca, egressMode: mode = 'on'}) {
  hostLookup = buildHostLookup(services)
  egressMode = mode === 'off' ? 'off' : 'on'

  // Emit the resolved allowlist once at startup so a missing/malformed service is visible immediately (rather than a silent raw-pipe later).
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
