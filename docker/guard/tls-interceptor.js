/*
 * Transparent TLS interceptor — see docs/tls-interceptor.md.
 *
 * The guard terminates the agent's TLS as a *server* and re-dials the real origin as a
 * *client*. For allowlisted hosts (the model providers) it rewrites the outbound
 * `Authorization` header to the real upstream key (keyed on SNI/host); for everything else
 * it pipes bytes raw (no termination of the credential). egress.sh REDIRECTs the agent's
 * 80/443 into these ports (kernel PREROUTING, scoped to the internal interface); this
 * process recovers the original destination via SNI (and, where available, SO_ORIGINAL_DST).
 *
 * The server half mints a per-SNI leaf cert signed by the box's internal CA (see
 * ca-signer.js); until that CA material is provisioned the server half refuses the handshake
 * rather than impersonating any host. The client half trusts the system CA bundle, so the
 * real origin verifies normally.
 */

import net from 'node:net'
import tls from 'node:tls'

import {createCaSigner} from './ca-signer.js'

const TLS_SERVER_PORT = Number(process.env.TLS_SERVER_PORT || 8443) // 443 REDIRECT
const HTTP_SERVER_PORT = Number(process.env.HTTP_SERVER_PORT || 8080) // 80  REDIRECT

// Built once at startup from the allowlisted services + the decrypted refs; maps a service's upstream hostname to {name, apiKeyEnv} so an intercepted flow can pick the right credential.
let hostLookup = new Map() // hostname (lowercased) -> {name, apiKeyEnv}
let refs = {}
let signer = null // CA signer that mints per-SNI leaf certs (null until CA material arrives)

function buildHostLookup(providers) {
  const map = new Map()
  for (const [name, provider] of Object.entries(providers ?? {})) {
    if (!provider || typeof provider.baseURL !== 'string') continue
    try {
      const host = new URL(provider.baseURL).hostname.toLowerCase()
      map.set(host, {name, apiKeyEnv: provider.apiKeyEnv})
    } catch {
      // baseURL without a scheme/hostname cannot be intercepted by SNI.
    }
  }
  return map
}

// Resolve the real upstream key for a hostname, or null when it is not allowlisted.
function realKeyFor(hostname) {
  const hit = hostLookup.get(String(hostname).toLowerCase())
  if (!hit) return null
  const key = refs[hit.apiKeyEnv]
  return typeof key === 'string' && key.length > 0 ? key : null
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

// Serialize a request head with the Authorization header replaced (or dropped, when key is null).
function rewriteHead(headText, key) {
  const lines = headText.split('\r\n')
  const out = [lines[0]]
  for (const line of lines.slice(1)) {
    if (/^authorization\s*:/i.test(line)) {
      if (key) out.push(`Authorization: Bearer ${key}`)
      continue
    }
    out.push(line)
  }
  return `${out.join('\r\n')}\r\n`
}

function serveTls(tlsPort) {
  const server = tls.createServer({
    SNICallback: (servername, cb) => {
      // Mint a per-SNI leaf cert signed by the box's CA so the agent's handshake succeeds; without CA material we refuse cleanly rather than present nothing.
      if (!signer?.hasMaterial) {
        const err = new Error('no CA material configured (deferred: secret placement)')
        console.error(JSON.stringify({event: 'tls-intercept', servername, error: err.message}))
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
      console.error(JSON.stringify({event: 'tls-intercept', error: 'no upstream host (SNI absent, SO_ORIGINAL_DST unresolved)'}))
      client.destroy()
      return
    }

    const key = realKeyFor(upstreamHost)

    // Client half trusts the system CA bundle (real origin verifies normally).
    const upstream = tls.connect({
      host: upstreamHost,
      port: upstreamPort,
      servername: upstreamHost
    }, () => {
      // Allowlisted host with a real key: buffer the request head, rewrite Authorization, then forward. Otherwise this is a raw byte pipe (non-credential'd passthrough).
      if (key == null) {
        client.pipe(upstream)
        upstream.pipe(client)
        return
      }
      forwardWithRewrite(client, upstream, key)
    })

    upstream.on('error', (err) => {
      console.error(JSON.stringify({event: 'tls-intercept', host: upstreamHost, port: upstreamPort, error: err.message}))
      client.destroy()
    })
    client.on('error', () => upstream.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })

  server.on('error', (err) => {
    console.error(JSON.stringify({event: 'tls-intercept-listen-error', port: tlsPort, message: err.message}))
  })

  server.listen(tlsPort, '0.0.0.0', () => {
    console.error(JSON.stringify({event: 'tls-intercept-listen', port: tlsPort}))
  })
}

// Buffer the client's request head, rewrite Authorization with the real key, then pipe the rest (body + any already-buffered bytes) straight through to the upstream.
function forwardWithRewrite(client, upstream, key) {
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
    upstream.write(Buffer.from(rewriteHead(headText, key), 'latin1'))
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
    console.error(JSON.stringify({event: 'http-intercept-listen-error', port: httpPort, message: err.message}))
  })

  server.listen(httpPort, '0.0.0.0', () => {
    console.error(JSON.stringify({event: 'http-intercept-listen', port: httpPort}))
  })
}

// Entry point called by server.js after it has decrypted the secrets. providers maps name -> {apiKeyEnv, baseURL, ...} (the allowlisted services; sourcing this from config.yml `services` is pending); secrets is the decrypted credentials object (refs: apiKeyEnv -> key); ca is the box CA ({key, cert} PEM) for minting leaf certs.
export function startInterceptor({providers, secrets, ca}) {
  refs = secrets?.refs ?? {}
  hostLookup = buildHostLookup(providers)
  signer = createCaSigner(ca)
  serveTls(TLS_SERVER_PORT)
  servePlainHttp(HTTP_SERVER_PORT)
}
