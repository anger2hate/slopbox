# TLS interceptor → DeepInfra `400 Request Header Or Cookie Too Large`

## Status: resolved

The interceptor no longer hand-frames the HTTP/1.1 request. The allowlisted path now
terminates the agent's TLS and feeds the decrypted socket into a plain Node `http.Server`,
whose requests are forwarded by [`http-proxy-middleware`](https://github.com/chimurai/http-proxy-middleware).
Node's battle-tested HTTP client re-frames the request line, headers, `Content-Length`/
chunked body, and keep-alive correctly, and `on.proxyReq` swaps the fake `proxy_secret` for
the real key. Verified end-to-end: a mock origin receives the exact declared `Content-Length`
and the swapped `Authorization` key, and returns `200` (not `400`).

## Root cause

The previous implementation (`forwardWithRewrite`) re-framed the forwarded request by hand.
`findHeadEnd()` returns `end = idx + 4` (the position *after* the `\r\n\r\n` terminator) and
the code sliced `buf.slice(0, end - 4)` — dropping the terminator — then wrote the head back
upstream without re-appending `\r\n\r\n`. The first body byte was glued onto the final header
line, so DeepInfra's nginx never saw the end of the header block and kept consuming body
bytes as "headers" until it overran `large_client_header_buffers` → the misleading
`400 Request Header Or Cookie Too Large`.

This is exactly the class of bug that delegating to a proper proxy library eliminates: the
framing decisions (terminator, `Content-Length`, chunked vs. fixed, keep-alive connection
reuse, `Host`/`changeOrigin`) are all made by code that has been exercised far more than a
hand-rolled byte pipe.

## Why the earlier evidence looked clean but was still broken

The forwarded *body* was byte-exact (`sentBodyBytes == declaredContentLength`) because the
body bytes really were forwarded — just glued to a head whose terminator had been stripped.
`tls-debug-head` logged only `headText` (the head *after* the `end - 4` slice), i.e. the
terminator-stripped string, so the 604-byte head looked clean while the one byte that
mattered (`\r\n\r\n` between head and body) was missing on the wire.

## The two paths compared (historical)

| | old port-3000 broker | transparent TLS interceptor (current) |
|---|---|---|
| TLS | agent —TLS→ origin directly (no termination) | guard **terminates** agent TLS, re-dials origin |
| credential swap | broker rewrote `baseURL` + injected key | guard swaps `proxy_secret` → real key in `proxyReq` |
| framing | `http-proxy-middleware` (Node http client) | `http-proxy-middleware` (Node http client) |
| result vs DeepInfra | **works** | **works** |

The current interceptor is now the *same* `http-proxy-middleware` that the old port-3000
broker used for forwarding — the only difference is that TLS is terminated by the guard
instead of the agent dialing the origin directly.

## The new allowlisted data path

```
agent (TLS) ──► guard tls.createServer (SNI leaf cert)
                          │  allowlisted host?
                          ▼ yes
                 Decrypted socket → http.Server
                          │
                          ▼
         createProxyMiddleware({ changeOrigin, router: https://<host>, on.proxyReq })
                          │  proxyReq swaps Authorization: <proxy_secret> → <real key>
                          ▼
                     real origin (https)
```

- `httpServer.emit('connection', client)` feeds each decrypted socket into the shared
  `http.Server` created once at startup.
- `router` picks `https://<hostname>` from the request Host (which, on the decrypted socket,
  is the SNI host the agent dialed); `changeOrigin` rewrites `Host` to the upstream.
- `on.proxyReq` reads the agent's `Authorization` header and swaps the `proxy_secret` for
  the real key before the request is written.
- Non-allowlisted hosts still take the raw byte pipe (no credential handling, no HTTP
  termination), as before.

## Timeline of fixes applied

All on branch `wire-services-config`.

1. `d17af20` — split `secrets.js` read/unlink so a bind-mount `unlink` `EBUSY` is not
   misreported as a read failure (decryption now succeeds). `--force-recreate` so a fresh
   `secrets.key` is re-mounted on every `up`.
2. `42741b9` — `tls-debug-head`: dump the exact post-swap request head to `tls.log`.
3. `09078de` — forward the request body by exact `Content-Length` (was a blind pipe).
4. `7fd7432` — graceful half-close (`end()` not `destroy()`) for SSE/slow responses.
5. `deb7843` — `tls-debug-resp` capture the origin's response body (honors `Content-Length`).
6. **Resolve** — replace the hand-rolled `forwardWithRewrite` with `http.Server` +
   `http-proxy-middleware`; add `http-proxy-middleware` (^4.2.1) to the guard deps.

The interim `frameHead()` terminator fix (step 5 in the prior pass) is superseded: the
allowlisted path no longer hand-builds the request head at all.

## Files involved

- [`docker/guard/tls-interceptor.js`](../docker/guard/tls-interceptor.js) — MITM,
  `serveTls`/`servePlainHttp`, the shared `http.Server`, and the `http-proxy-middleware`
  forwarding (allowlisted path) + raw pipe (non-allowlisted).
- [`docker/guard/package.json`](../docker/guard/package.json) /
  [`docker/guard/package-lock.json`](../docker/guard/package-lock.json) — added
  `http-proxy-middleware` dependency.
- [`docker/guard/server.js`](../docker/guard/server.js) — decrypt + `startInterceptor`.
- [`docker/guard/secrets.js`](../docker/guard/secrets.js) — sealed-payload decrypt.
- [`docker/guard/logger.js`](../docker/guard/logger.js) — JSONL to `logs/<stream>.log`.
- [`test/suites/tls-interceptor.js`](../test/suites/tls-interceptor.js) — unit tests for
  `buildHostLookup`, `swapFor`, `swapSecret`.

## Reproduce / verify

Build and run the guard with the new dependency, then trigger an inference request:

```bash
slopbox up <box>          # rebuilds the guard image (npm install pulls http-proxy-middleware)
# trigger an inference request, then:
grep -E 'tls-rewrite|tls-proxy-status|tls-upstream-error|tls-path' \
  <box>/.slopbox/logs/tls.log | tail -20
```

A working flow shows `tls-rewrite` (`replaced: true`) followed by `tls-proxy-status` with a
`200` (or `4xx` that DeepInfra genuinely returns for the *content*, not framing).
