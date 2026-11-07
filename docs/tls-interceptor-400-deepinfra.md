# TLS interceptor → DeepInfra `400 Request Header Or Cookie Too Large`

## tl;dr

The transparent TLS interceptor forwards a provably clean request to DeepInfra, yet
DeepInfra's own nginx (not our guard) returns `400 Request Header Or Cookie Too Large`.
The guard is **byte-exact correct** on both the request-head rewrite and the
request-body forwarding; the problem is in the TLS-interceptor path (or how the guard
frames the request), because the **older port-3000 proxy (no TLS termination) works
perfectly** against the same agent + the same DeepInfra endpoint.

**Status: un-fixed.** This document is the handoff for the next debugging pass.

## The two paths compared

| | old port-3000 broker | transparent TLS interceptor (current) |
|---|---|---|
| TLS | agent —TLS→ origin directly (no termination) | guard **terminates** agent TLS, re-dials origin |
| credential swap | broker rewrote `baseURL` + injected key | guard swaps `proxy_secret` → real key in the request head |
| result vs DeepInfra | **works** | `400 Request Header Or Cookie Too Large` |

Because the agent and DeepInfra are unchanged and only the interceptor differs, the
failure must originate in something the interceptor does to the connection — even
though the *bytes it forwards* look correct.

## Timeline of fixes already applied (and ruled out)

All on branch `wire-services-config`. None resolved the 400.

1. `d17af20` — split `secrets.js` read/unlink so a bind-mount `unlink` `EBUSY` is not
   misreported as a read failure (decryption now succeeds). `--force-recreate` in
   `compose.js` so a fresh `secrets.key` is re-mounted on every `up`.
2. `42741b9` — `tls-debug-head`: dump the exact post-swap request head to `tls.log`
   behind `TLS_DEBUG_HEAD=1`.
3. `09078de` — forward the request body by **exact `Content-Length`** (was a blind
   pipe) so body bytes can't bleed into the header parse.
4. `7fd7432` — graceful half-close (`end()` not `destroy()`) for SSE/slow responses.
5. `deb7843` — `tls-debug-resp` also captures the origin's response **body** (honors
   the origin's own `Content-Length`) so we see the reason inside nginx's 400 page.

## The observed evidence (ground truth)

`tls-debug-head` (request the guard forwarded):

```
POST /v1/openai/chat/completions HTTP/1.1
host: api.deepinfra.com
authorization: Bearer sk-di-zdyn...<real key, swapped correctly>   replaced:true
content-length: 28074
headBytes: 604
```

`tls-debug-resp` (what DeepInfra sent back):

```
sentBodyBytes:         28074
declaredContentLength: 28074        # EXACT match — body forwarding is correct
respHead:
  HTTP/1.1 400 Bad Request
  Server: nginx/1.24.0 (Ubuntu)
  Content-Type: text/html
  Content-Length: 242
  Connection: close
```

So: a 604-byte head, a body forwarded byte-for-byte (`28074 == 28074`), yet nginx
says "request header or cookie too large." A 604-byte head can **never** trip nginx's
`large_client_header_buffers` (8 KB default). The message is therefore misleading —
it is not caused by a large header/cookie in the forwarded head.

## Why the message is a red herring

nginx returns `400 Request Header Or Cookie Too Large` whenever its **header parser
sees the request line + headers exceed the buffer**, but it *also* surfaces this when
the byte stream is **mis-framed** so that body bytes are parsed as headers. Since the
guard now forwards an exact-`Content-Length` body, the remaining ways this can still
happen are all *below* the application layer where we can't see them in `tls.log`:

1. **TLS record framing.** The guard is a TLS server to the agent and a TLS client to
   the origin. If the re-originated TLS stream mis-orders or coalesces application
   bytes (e.g. the head and body land in the same TLS record the origin parses as two
   requests, or the origin's HTTP parser reads past the head into the body), nginx
   sees garbage "headers." This is invisible to us because we only log the *decrypted*
   head/body, which are correct — the corruption happens on the wire-level framing.
2. **An extra/duplicate request on one connection.** The agent uses
   `connection: keep-alive`. If the guard re-originates and the keep-alive framing
   causes two requests to be concatenated (or a prior response body to be replayed as
   a request), nginx reads a second "request" whose "headers" are actually body bytes.
3. **`SO_ORIGINAL_DST` / destination recovery is a stub.** `originalDst()` returns
   `{host:null, port:null}`, so the interceptor keys entirely on SNI. If SNI is absent
   or mismatched for the request the agent *actually* sends, the guard may connect to
   the wrong origin or send the request to a default host that 400s.

## What is NOT the cause (ruled out by evidence)

- Header size (604 bytes ≪ 8 KB).
- Body length mismatch (`sentBodyBytes == declaredContentLength`).
- Credential swap (key swapped once, correctly, `replaced:true`).
- Credential file/decrypt (decryption succeeds; `EBUSY` warning is benign — a
  bind-mounted file can't be unlinked in-container, and the key is still held in RAM).
- SSE handling (response is a raw `pipe`; fixed half-close so streams aren't severed).

## What to check next (ranked)

1. **Capture the 242-byte nginx response body** (`tls-debug-resp.respBody`, now
   logged). It names the *specific* reason and will tell us whether this is a framing
   error or DeepInfra's auth/edge rejecting the request for a different reason than
   the text implies.
2. **TLS record-level dump** — log raw TLS record boundaries on the re-originated
   socket (or `tcpdump` on the guard's upstream leg) to confirm the head and body are
   in the correct TLS records, not coalesced/reordered.
3. **Keep-alive framing** — verify the guard honors/re-relays `Connection: keep-alive`
   correctly and does not concatenate requests on a reused upstream socket.
4. **`SO_ORIGINAL_DST`** — implement real destination recovery (the current stub
   relies wholly on SNI) so mismatched-SNI dials don't hit a wrong/default host.
5. **A/B against the old broker** — diff the exact wire-level bytes (request head +
   TLS framing) the old port-3000 path sends vs. what the interceptor sends, with
   `tcpdump`, to find the one difference the origin can see.

## Files involved

- [`docker/guard/tls-interceptor.js`](../docker/guard/tls-interceptor.js) — MITM,
  head rewrite, `forwardWithRewrite`, `serveTls`/`servePlainHttp`.
- [`docker/guard/server.js`](../docker/guard/server.js) — decrypt + `startInterceptor`.
- [`docker/guard/secrets.js`](../docker/guard/secrets.js) — sealed-payload decrypt.
- [`docker/guard/logger.js`](../docker/guard/logger.js) — JSONL to `logs/<stream>.log`.
- [`runner/lib/compose.js`](../runner/lib/compose.js) / [`runner/actions/up.js`](../runner/actions/up.js) — stack up + env passthrough.

## Reproduce

```bash
TLS_DEBUG_HEAD=1 slopbox up <box>
# trigger an inference request, then:
grep -E 'tls-debug-(head|resp)|tls-rewrite|tls-upstream-error|tls-path' \
  <box>/.slopbox/logs/tls.log | tail -20
```
