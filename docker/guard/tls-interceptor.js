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

/* Parse an HTTP/1.1 request head (up to \r\n\r\n); returns -1 until the delimiter is present. The caller caps how much it buffers so a runaway/malformed stream can't grow unbounded; a well-formed request always ends its head with \r\n\r\n well under the cap. */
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

    /*
     * Forward the body by exact Content-Length rather than streaming whatever remains:
     * the MITM must preserve byte-level framing so the upstream never mis-reads body
     * bytes as extra request headers (which nginx surfaces as "request header or cookie
     * too large"). The head rewrite only mutates the Authorization header value, so
     * Content-Length (which counts body bytes) is unaffected; we still forward exactly
     * the body bytes the client declared, and pass any surplus transparently.
     */
    const contentLength = /^content-length:\s*(\d+)/im.exec(text)?.[1]
      ? parseInt(/^content-length:\s*(\d+)/im.exec(text)[1], 10)
      : null
    let bodyBytes = 0
    const flushBody = (part) => {
      if (contentLength != null && bodyBytes + part.length > contentLength) {
        // Split at the exact boundary so we never over-send past Content-Length.
        const take = contentLength - bodyBytes
        upstream.write(part.slice(0, take))
        bodyBytes += take
        if (take < part.length) upstream.write(part.slice(take))
      } else {
        upstream.write(part)
        bodyBytes += part.length
      }
    }

    if (!replaced) {
      log({event: 'tls-rewrite', host: service.name, replaced: false, error: 'proxy_secret not found in request head; forwarded byte-for-byte with the fake key'})
    } else {
      log({event: 'tls-rewrite', host: service.name, replaced: true})
    }
    /* Debug: capture the exact head we forward (raw, CRLF preserved via latin1) so an upstream 400 "header too large" can be traced to the offending header(s). Emits the head AFTER the proxy_secret swap — precisely what DeepInfra's nginx receives. */
    if (process.env.TLS_DEBUG_HEAD === '1') {
      log({event: 'tls-debug-head', host: service.name, replaced, contentLength, headBytes: text.length, head: text})
    }
    upstream.write(Buffer.from(text, 'latin1'))
    headSent = true
    client.removeListener('data', onData)

    /* Debug: tally the bytes actually sent after the head, and capture the upstream's first response (head + body) to see the exact reason an origin rejects us (e.g. nginx's 400 body) — this is the ground truth when a clean request still 400s. */
    if (process.env.TLS_DEBUG_HEAD === '1') {
      let sentBytes = rest.length
      let respBuf = Buffer.alloc(0)
      let respLogged = false
      const onSent = (c) => { sentBytes += c.length }
      const onResp = (c) => {
        if (respLogged) return
        // Parse the response head, then honor its Content-Length to also capture the body bytes that carry the actual error text.
        respBuf = respBuf.length < 65536 ? Buffer.concat([respBuf, c]) : respBuf
        const e = findHeadEnd(respBuf)
        if (e === -1) return
        const respHeadText = respBuf.slice(0, e - 4).toString('latin1')
        const respCl = /^content-length:\s*(\d+)/im.exec(respHeadText)?.[1]
        const need = e + (respCl ? parseInt(respCl, 10) : 0)
        if (respBuf.length < need) return
        respLogged = true
        upstream.removeListener('data', onResp)
        log({
          event: 'tls-debug-resp',
          host: service.name,
          sentBodyBytes: sentBytes,
          declaredContentLength: contentLength,
          respHead: respHeadText,
          respBody: respBuf.slice(e, need).toString('utf8')
        })
      }
      client.on('data', onSent)
      upstream.on('data', onResp)
    }

    if (rest.length > 0) flushBody(rest)
    client.on('data', flushBody)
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
