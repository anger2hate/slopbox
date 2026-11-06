/*
 * Transparent TLS interceptor (pure forwarding proxy — see docs/tls-interceptor.md).
 *
 * The guard terminates the agent's TLS as a *server* and re-dials the real origin
 * as a *client*, then pipes bytes between the two. The agent believes it is talking
 * directly to the origin because egress.sh REDIRECTs its 80/443 into these ports
 * (kernel PREROUTING, scoped to the internal interface) and this process recovers
 * the original destination via SO_ORIGINAL_DST / SNI.
 *
 * STATUS: pure proxy only. The three "DEFERRED:" seams below are intentionally
 * unfinished and marked inline so they can be completed in one place later:
 *
 *   1. How real secrets (SERVER_CERT/SERVER_KEY/UPSTREAM_CA) reach the guard.
 *   2. How the fake credentials the agent presents are created.
 *   3. How token/credential swapping occurs at the proxy.
 *
 * Until cert material exists, the TLS listener cannot mint a cert for the agent's
 * SNI, so it refuses (drops) the handshake rather than impersonating any host with
 * missing material — the agent's CA-trust requirement is deferred with it.
 */

import net from 'node:net'
import tls from 'node:tls'

// A cert/key presented for the *server* half of the interceptor, and the CA bundle
// trusted for the *client* (upstream) half. The agent must trust the CA that signed
// these or every intercepted handshake fails.
// DEFERRED (how secrets reach the guard): where this material comes from and how it
// is mounted into the guard are a later milestone. Until then, read from the env
// (never written to disk) and refuse to mint certs when absent.
import {SERVER_CERT, SERVER_KEY, UPSTREAM_CA} from './tls-material.js'

const TLS_SERVER_PORT = Number(process.env.TLS_SERVER_PORT || 8443) // 443 REDIRECT
const HTTP_SERVER_PORT = Number(process.env.HTTP_SERVER_PORT || 8080) // 80  REDIRECT

// ---------------------------------------------------------------------------
// SO_ORIGINAL_DST recovery
// ---------------------------------------------------------------------------

/*
 * Recover the original destination from a REDIRECT'd socket. On Linux this is
 * SO_ORIGINAL_DST via getsockopt on the accepted socket; Node does not expose it
 * directly, so this is a stub for now — the pure-proxy milestone relies on SNI.
 *
 * DEFERRED / open question (docs/tls-interceptor.md): native helper vs.
 * conntrack/`ss` lookup vs. SNI-only. SNI alone is acceptable for 443 (the SNI is
 * present in the ClientHello), but NOT for 80 where there is no SNI to recover the
 * destination from. Until this is resolved, port-80 flows have no recoverable
 * target and are handled by redirecting to 443 (see servePlainHttp).
 */
function originalDst(_socket) {
  return {host: null, port: null}
}

// ---------------------------------------------------------------------------
// Upstream re-dial (TLS client half)
// ---------------------------------------------------------------------------

function hasCertMaterial() {
  return Boolean(SERVER_CERT && SERVER_KEY)
}

// Terminate the agent's TLS as a server on `port`, then re-dial the origin (TLS)
// and pipe bytes. This is the pure proxy: no credential swap yet.
function serveTls(port) {
  const server = tls.createServer({
    SNICallback: (servername, cb) => {
      // DEFERRED (token swapping): for now, validate the servername and hand it a
      // per-host cert so the agent's handshake succeeds. Later this is where the
      // guard selects which upstream credential to attach.
      //
      // Until SERVER_CERT/SERVER_KEY exist (DEFERRED 1), we cannot mint a forged
      // cert the agent will accept, so refuse the handshake cleanly instead of
      // crashing or presenting nothing.
      if (!hasCertMaterial()) {
        // No cert to present → drop; the agent sees a plain TLS alert/abort rather
        // than a forged host identity. Only interceptable once cert material lands.
        const err = new Error('no SERVER_CERT/SERVER_KEY configured (DEFERRED: secret placement)')
        console.error(JSON.stringify({event: 'tls-intercept', servername, error: err.message}))
        return cb(err)
      }
      cb(null, tls.createSecureContext({cert: SERVER_CERT, key: SERVER_KEY}))
    }
  }, (client) => {
    const {host, port} = originalDst(client)
    // SNI is the authoritative target when available (and the only target for
    // port-443 flows); SO_ORIGINAL_DST is the fallback and the tie-breaker for
    // the non-SNI / port-80 case.
    const servername = client.servername
    const upstreamHost = servername || host
    const upstreamPort = port || 443

    if (!upstreamHost) {
      console.error(JSON.stringify({event: 'tls-intercept', error: 'no upstream host (SNI absent, SO_ORIGINAL_DST unresolved)'}))
      client.destroy()
      return
    }

    // DEFERRED (token swapping): attach the real Authorization/credential header to
    // the upstream request here, from the guard's secret store, keyed on
    // upstreamHost. Everything between this comment and `tls.connect` is the seam
    // where the swap will live.
    const upstream = tls.connect({
      host: upstreamHost,
      port: upstreamPort,
      servername: upstreamHost,
      ca: UPSTREAM_CA // trust upstream's real cert
    }, () => {
      client.pipe(upstream)
      upstream.pipe(client)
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
    // Fatal only for this listener (e.g. EADDRINUSE); the broker/DNS/UI keep serving.
    console.error(JSON.stringify({event: 'tls-intercept-listen-error', port, message: err.message}))
  })

  server.listen(port, '0.0.0.0', () => {
    console.log(JSON.stringify({event: 'tls-intercept-listen', port}))
  })
}

// ---------------------------------------------------------------------------
// Port 80 (plain HTTP) — default option (1): 301 redirect onto the TLS path.
// ---------------------------------------------------------------------------

/*
 * The interceptor primarily targets HTTPS. For plain HTTP the doc's default is to
 * redirect 80 -> 443 (respond `301 https://…`) so everything lands on the TLS path.
 * The redirect target is the request's own Host header so the agent is sent to the
 * same name it dialed, now over TLS, where SNI recovers it.
 *
 * (Options (2) plain passthrough and (3) raw forward are reserved for later,
 * explicitly allowlisted, plain-HTTP endpoints — see docs/tls-interceptor.md.)
 */
function servePlainHttp(port) {
  const server = net.createServer((client) => {
    // Minimal peek: we only need the Host header to build the 301 Location. Read
    // until \r\n\r\n (headers end), bounded, then respond and close. No full HTTP
    // parsing is required to redirect.
    let buf = Buffer.alloc(0)
    const onData = (chunk) => {
      buf = buf.length < 8192 ? Buffer.concat([buf, chunk]) : buf
      const end = buf.indexOf('\r\n\r\n')
      if (end === -1) return // keep buffering the request head
      client.removeListener('data', onData)

      const head = buf.slice(0, end).toString('latin1')
      const host = /^host:\s*([^\r\n]+)/im.exec(head)?.[1]?.trim()

      if (!host) {
        // HTTP/1.0 without a Host header: nothing to redirect to. Drop rather than
        // fabricate a host; the client's own 443 retry (with SNI) is what should
        // reach the TLS path anyway.
        client.destroy()
        return
      }
      // Strip any port from the Host (e.g. "api.example.com:80" -> host only).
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
    console.error(JSON.stringify({event: 'http-intercept-listen-error', port, message: err.message}))
  })

  server.listen(port, '0.0.0.0', () => {
    console.log(JSON.stringify({event: 'http-intercept-listen', port}))
  })
}

serveTls(TLS_SERVER_PORT)
servePlainHttp(HTTP_SERVER_PORT)
