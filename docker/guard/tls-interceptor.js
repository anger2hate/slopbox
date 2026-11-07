/*
 * Transparent TLS interceptor — see docs/tls-interceptor.md.
 *
 * The guard terminates the agent's TLS as a *server* and re-dials the real origin as a
 * *client*. For allowlisted hosts (the model providers declared in config.yml `services:`)
 * it rewrites the outbound `proxy_secret` (the fake value the agent holds) to the real
 * upstream key (keyed on SNI/host); for everything else it pipes bytes raw (no termination
 * of the credential). egress.sh REDIRECTs the agent's 80/443 into these ports (kernel
 * PREROUTING, scoped to the internal interface); this process recovers the original
 * destination via SNI (and, where available, SO_ORIGINAL_DST).
 *
 * The server half mints a per-SNI leaf cert signed by the box's internal CA (see
 * ca-signer.js); until that CA material is provisioned the server half refuses the handshake
 * rather than impersonating any host. The client half trusts the system CA bundle, so the
 * real origin verifies normally.
 */

import net from 'node:net'
import tls from 'node:tls'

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

// Resolve the swap target for a hostname, or null when it is not allowlisted.
function swapFor(hostname) {
  return hostLookup.get(String(hostname).toLowerCase()) ?? null
}

// Recover the original destination from a REDIRECT'd socket. Node exposes no SO_ORIGINAL_DST directly; this remains a stub so the pure-SNI path is the current recovery (sufficient for 443, and port 80 is 301-redirected onto TLS). See the open question in docs/tls-interceptor.md.
function originalDst(_socket) {
  return {host: null, port: null}
}

// Parse an HTTP/1.1 request head (up to \r\n\r\n); returns null until complete.
function findHeadEnd(buf) {
  const idx = buf.indexOf('\r\n\r\n')
  return idx === -1 ? -1 : idx + 4
}

// Rewrite the head: blind-replace every occurrence of the fake `proxySecret` literal with the real key. Honors the `proxy_secret` contract — the agent sends the fake value, and the guard swaps it out of band, so any header (or part of one) carrying the fake string is corrected. Returns {text, replaced}; replaced is false when there was nothing to swap (no proxySecret, key equals proxySecret, or the literal never appeared).
function rewriteHead(headText, service) {
  const key = service.key
  const secret = service.proxySecret
  if (!secret || key === secret) return {text: headText, replaced: false}
  const text = headText.split(secret).join(key)
  return {text, replaced: text !== headText}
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

    // Client half trusts the system CA bundle (real origin verifies normally).
    const upstream = tls.connect({
      host: upstreamHost,
      port: upstreamPort,
      servername: upstreamHost
    }, () => {
      // Allowlisted host with a real key + proxy_secret: buffer the request head, swap the fake for the real key, then forward. Otherwise this is a raw byte pipe (non-credential'd passthrough).
      if (service == null) {
        client.pipe(upstream)
        upstream.pipe(client)
        return
      }
      forwardWithRewrite(client, upstream, service)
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
    client.on('error', () => upstream.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })

  server.on('error', (err) => {
    log({event: 'tls-listen-error', port: tlsPort, code: err.code ?? null, error: err.message})
  })

  server.listen(tlsPort, '0.0.0.0', () => {
    log({event: 'tls-listen', port: tlsPort})
  })
}

// Buffer the client's request head, rewrite the fake proxy_secret with the real key, then pipe the rest (body + any already-buffered bytes) straight through to the upstream.
function forwardWithRewrite(client, upstream, service) {
  let buf = Buffer.alloc(0)
  let headSent = false

  const onData = (chunk) => {
    if (headSent) {
      upstream.write(chunk)
      return
    }
    buf = buf.length < 131072 ? Buffer.concat([buf, chunk]) : buf
    const end = findHeadEnd(buf)
    if (end === -1) return // keep buffering until the head completes

    const headText = buf.slice(0, end - 4).toString('latin1')
    const rest = buf.slice(end)
    const {text, replaced} = rewriteHead(headText, service)
    if (!replaced) {
      log({event: 'tls-rewrite', host: service.name, replaced: false, error: 'proxy_secret not found in request head; forwarded byte-for-byte with the fake key'})
    } else {
      log({event: 'tls-rewrite', host: service.name, replaced: true})
    }
    /* Debug: capture the exact head we forward (raw, CRLF preserved via latin1) so an upstream 400 "header too large" can be traced to the offending header(s). Emits the head AFTER the proxy_secret swap — precisely what DeepInfra's nginx receives. */
    if (process.env.TLS_DEBUG_HEAD === '1') {
      log({event: 'tls-debug-head', host: service.name, replaced, headBytes: text.length, head: text})
    }
    upstream.write(Buffer.from(text, 'latin1'))
    headSent = true
    client.removeListener('data', onData)
    if (rest.length > 0) upstream.write(rest)
    client.pipe(upstream)
    upstream.pipe(client)
  }

  client.on('data', onData)
}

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

// Entry point called by server.js after it has decrypted the secrets. services is the resolved allowlist (array of {name, hostname, key, proxySecret}) the runner ships from config.yml `services:`; it keys SNI interception and the proxy_secret -> real-key swap. ca is the box CA ({key, cert} PEM) for minting leaf certs.
export function startInterceptor({services, ca}) {
  hostLookup = buildHostLookup(services)

  // Emit the resolved allowlist once at startup so a missing/malformed service is visible immediately (rather than a silent raw-pipe later).
  const entries = [...hostLookup.entries()].map(([hostname, s]) => ({hostname, name: s.name, hasKey: typeof s.key === 'string' && s.key.length > 0}))
  if (entries.length === 0) {
    log({event: 'tls-allowlist', count: 0, error: 'no allowlisted services — all 80/443 traffic pipes raw (no credential swap)'})
  } else {
    log({event: 'tls-allowlist', count: entries.length, hosts: entries})
  }

  signer = createCaSigner(ca)
  serveTls(TLS_SERVER_PORT)
  servePlainHttp(HTTP_SERVER_PORT)
}

// Exported for tests: the pure mapping + rewrite logic, decoupled from the socket plumbing.
export {buildHostLookup, rewriteHead}
