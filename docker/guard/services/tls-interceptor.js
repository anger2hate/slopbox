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
   {name, hostname, key, fake} so an intercepted flow can bind, route, and swap credentials. */
let hostLookup = new Map() // canonicalized hostname -> {name, hostname, key, fake}
let networkLookup = new Map() // exact canonicalized hostname -> allowed TCP port set
let signer = null // CA signer that mints per-SNI leaf certs (null until CA material arrives)
let egressMode = 'off' // 'on' | 'off' — 'off' (default) refuses non-allowlisted hosts (no raw pipe out the guard's egress)

/* The single authority-canonicalization rule shared by api_proxy map construction, lookups,
   SNI selection, network matching, and HTTP authority comparison: lowercase and remove one
   trailing DNS root dot. Exact hostname matching never broadens to subdomains. */
export function canonicalizeHost(hostname) {
  return String(hostname).toLowerCase().replace(/\.$/, '')
}

function buildHostLookup(services) {
  const map = new Map()
  for (const service of services ?? []) {
    if (!service || typeof service.hostname !== 'string' || typeof service.key !== 'string') continue
    const hostname = canonicalizeHost(service.hostname)
    map.set(hostname, {
      name: service.name,
      hostname,
      key: service.key,
      fake: typeof service.fake === 'string' ? service.fake : null
    })
  }
  return map
}

// Return the swap target for a hostname or null; injectable lookup keeps resolution pure/testable.
function swapFor(hostname, lookup = hostLookup) {
  return lookup.get(canonicalizeHost(hostname)) ?? null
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

// Port 80 forwards the intact request in on mode; off mode admits only exact network Host:80.
export function selectHttpPath(hostname, {
  network = networkLookup,
  mode = egressMode
} = {}) {
  if (mode !== 'off') return 'network'
  return allowsHostPort(hostname, 80, network) ? 'network' : 'denied'
}

// Stub for SO_ORIGINAL_DST recovery: SNI names TLS, port 80 reads the HTTP Host header.
function originalDst(_socket) {
  return {host: null, port: null}
}

/* Parse an HTTP/1.1 request head (up to \r\n\r\n); returns -1 until the delimiter is present.
   Only the port-80 redirect path still hand-parses a head (to read Host); the allowlisted
   443 path lets Node's http server do the parsing. */
export function findHeadEnd(buf) {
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

/* Shared authority canonicalization for the api_proxy admission boundary: lowercase and drop
   one trailing DNS root dot, matching map construction and SNI selection exactly. */
const ADMITTED_SERVICE = Symbol('admittedService')

/* Parse an HTTP/1.x authority (the Host header value) into {hostname, port} using the shared
   hostname canonicalization. Returns null for missing/malformed authorities. Explicit ports
   are preserved so callers can enforce HTTPS-port admission; IPv6 literals and CIDRs have no
   v1 admission and simply fail the hostname equality check downstream. */
export function parseAuthority(authority) {
  if (typeof authority !== 'string') return null
  const value = authority.trim()
  if (value.length === 0) return null
  if (/[\s,]/.test(value)) return null // guard against folded duplicate Host headers

  let host
  let port = null
  if (value.startsWith('[')) {
    const close = value.indexOf(']')
    if (close === -1) return null
    host = value.slice(1, close)
    const rest = value.slice(close + 1)
    if (rest.startsWith(':')) {
      port = Number(rest.slice(1))
      if (!Number.isInteger(port) || port < 0) return null
    } else if (rest.length !== 0) {
      return null
    }
  } else {
    const match = /^([^:]+)(?::(\d+))?$/.exec(value)
    if (!match) return null
    host = match[1]
    if (match[2] !== undefined) port = Number(match[2])
  }
  if (host.length === 0) return null
  return {hostname: canonicalizeHost(host), port}
}

/* Bind the admitted api_proxy service to a decrypted TLS socket before it is fed to the HTTP
   server. Every request carried on that socket (including keep-alive reuse) is validated and
   routed against this binding — never against the unvalidated request Host. */
function admitService(socket, service) {
  socket[ADMITTED_SERVICE] = service ?? null
  return socket[ADMITTED_SERVICE]
}

function boundServiceFor(socket) {
  return socket?.[ADMITTED_SERVICE] ?? null
}

/* Pure authority-admission predicate: a request is admitted only when the authority's hostname
   (canonicalized) equals the admitted service's hostname and any explicit port is HTTPS (443).
   A missing/malformed/mismatched authority (unlisted, alternate-service, literal-IP, or
   blocklisted Host) never reaches an upstream dial. */
export function authorityMatchesAdmitted(authority, service) {
  if (!service) return false
  if (typeof authority !== 'string') return false
  const parsed = parseAuthority(authority)
  if (!parsed) return false
  if (parsed.hostname !== canonicalizeHost(service.hostname)) return false
  if (parsed.port !== null && parsed.port !== 443) return false
  return true
}

/* Forward an allowlisted request through http-proxy-middleware. The target is the real
   upstream origin (changeOrigin rewrites Host) taken from the socket-admitted service — not
   the request Host. proxyReq swaps the agent's fake Authorization secret for that service's
   real key. */
let allowlistProxy = null
function buildAllowlistProxy() {
  return createProxyMiddleware({
    changeOrigin: true,
    router: (req) => {
      const service = boundServiceFor(req.socket)
      // A missing binding means the socket reached the proxy without admission: fail closed.
      if (!service) throw new Error('no api_proxy service bound to this socket')
      return `https://${service.hostname}`
    },
    on: {
      proxyReq: (proxyReq, req) => {
        const service = boundServiceFor(req.socket)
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
  // Two-way cleanup on create; a client that closed during the async dial is destroyed now.
  if (client.destroyed) {
    upstream.destroy()
    return
  }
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
  // Track client closure from before the first async DNS so an early abort never dials.
  let clientClosed = false
  client.once('close', () => { clientClosed = true })
  // Network entries re-resolve A records per connection and dial the selected address directly.
  const address = networkPath ? await resolveDialAddress(upstreamHost) : upstreamHost
  if (clientClosed || client.destroyed) {
    log({event: 'tls-dial-aborted', host: upstreamHost, reason: 'client closed during setup'})
    return
  }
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
    // Bind the SNI-resolved admitted service to this socket so every request routes against it.
    admitService(client, swapFor(upstreamHost))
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

/* The shared HTTP server that handles every allowlisted (decrypted-TLS) connection. It binds
   each request to its socket's admitted api_proxy service, refuses any authority that does not
   name that exact service (mismatched, unlisted, literal-IP, or malformed Host gets no upstream
   connection), then hands it to the proxy, which dials the bound origin and swaps the
   Authorization secret for the real key. Created once at startup; per-connection sockets are
   fed in via httpServer.emit('connection', client). */
const httpServer = http.createServer((req, res) => {
  dispatchAllowlistRequest(req, res)
})

/* Dispatch one allowlisted (decrypted-TLS) request: validate its authority against the socket's
   admitted api_proxy service and refuse (502, no upstream dial) on any mismatch, otherwise hand
   it to the proxy. Exported so the SNI/Host binding is directly unit-testable. */
export function dispatchAllowlistRequest(req, res) {
  const service = boundServiceFor(req.socket)
  if (!authorityMatchesAdmitted(req.headers?.host, service)) {
    log({
      event: 'tls-authority-mismatch',
      host: req.headers?.host,
      admitted: service ? service.hostname : null
    })
    res.writeHead(502, {'content-type': 'application/json'})
    res.end(JSON.stringify({error: {message: 'Bad gateway.'}}))
    return
  }
  if (!allowlistProxy) allowlistProxy = buildAllowlistProxy()
  allowlistProxy(req, res)
}

httpServer.on('clientError', (err, socket) => {
  log({event: 'tls-client-error', error: err.message})
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
  else socket.destroy()
})

/* Parse only a usable, port-80 Host header. Preferred for hostname recovery on every path
   (off-mode admission and on-mode forwarding): it lowercases, strips one trailing root dot,
   and refuses explicit non-80 ports so a stray :443 Host never dials port 80. */
export function parseHttpHost(head) {
  const value = /^host:[\t ]*([a-z0-9.-]+?)(?::(\d+))?[\t ]*\r?$/im.exec(head)
  if (!value) return null
  const hostname = value[1].toLowerCase().replace(/\.$/, '')
  const port = value[2] === undefined ? 80 : Number(value[2])
  return port === 80 ? hostname : null
}

/* Legacy Host parsing fallback (the pre-network-allowlist behavior): capture any non-empty
   Host value — including underscores and IPv6 literals — and strip one trailing explicit port.
   Used only as an on-mode fallback when the strict parser rejects a non-canonical authority;
   a host it returns that cannot be resolved simply fails the dial and closes. */
export function parseLegacyHost(head) {
  const host = /^host:\s*([^\r\n]+)/im.exec(head)?.[1]?.trim()
  if (!host) return null
  return host.replace(/:\d+$/, '')
}

function bridgePlainHttp(client, upstream, buffered) {
  // Destroy a client that already closed during the async dial before any upstream exists.
  if (client.destroyed) {
    upstream.destroy()
    return
  }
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
  // Track client closure from before the first async DNS so an early abort never dials.
  let clientClosed = false
  client.once('close', () => { clientClosed = true })
  const address = await resolveDialAddress(hostname)
  if (clientClosed || client.destroyed) {
    log({event: 'http-dial-aborted', host: hostname, reason: 'client closed during setup'})
    return
  }
  const upstream = net.connect({host: address, port: 80})
  bridgePlainHttp(client, upstream, buffered)
  log({event: 'http-network-forward', host: hostname, address})
}

// Maximum size of an incomplete HTTP/1.x head (before the \r\n\r\n delimiter); see fix 3.
export const MAX_HEAD_BYTES = 16 * 1024

// Port 80 forwards the intact original request: transparent on-mode, exact-host exceptions off-mode
function servePlainHttp(httpPort) {
  const server = net.createServer((client) => {
    let buf = Buffer.alloc(0)
    client.on('error', () => client.destroy())
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      const end = findHeadEnd(buf)
      if (end === -1) {
        // Incomplete head: reject and close once the delimiter is still absent past the bound.
        if (buf.length > MAX_HEAD_BYTES) {
          log({event: 'http-head-too-large', bytes: buf.length, limit: MAX_HEAD_BYTES})
          client.destroy()
        }
        return
      }
      client.pause()
      client.removeListener('data', onData)

      const head = buf.slice(0, end - 4).toString('latin1')
      if (egressMode === 'off') {
        // Off mode: strict exact-host admission only.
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
        log({event: 'http-denied', host: hostname, reason: 'egress off, not allowlisted'})
        client.destroy()
        return
      }

      // On-mode: forward the intact request; 301-to-HTTPS broke plain-HTTP clients and dropped the path.
      const hostname = parseHttpHost(head) ?? parseLegacyHost(head)
      if (!hostname) {
        client.destroy()
        return
      }
      forwardPlainHttp(client, buf, hostname).catch((err) => {
        log({event: 'http-network-error', host: hostname, error: err.message})
        client.destroy()
      })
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
export function startInterceptor({services, ca, egressMode: mode = 'off', networkAllowlist = []}) {
  hostLookup = buildHostLookup(services)
  networkLookup = buildNetworkLookup(networkAllowlist)
  egressMode = mode === 'on' ? 'on' : 'off'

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
export {buildHostLookup, swapFor, swapSecret, admitService, boundServiceFor}
