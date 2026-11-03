/*
 * TCP relay that exposes the agent's dsh web UI to the host.
 *
 * The agent lives on the *internal* `proxy-net`, from which Docker will not
 * publish ports (see docs/egress-gateway.md / docker/README.md). The guard sits
 * on both `proxy-net` and the non-internal `guard-egress`, so the UI port is
 * published on the guard (compose `ports:`) and this relay forwards the bytes to
 * the agent over `proxy-net`. It is a raw TCP pipe, so the dsh UI's HTTP +
 * websocket traffic passes through unchanged.
 */

import net from 'node:net'

import {emit} from './logger.js'

const LISTEN_HOST = process.env.UI_RELAY_HOST || '0.0.0.0'
const LISTEN_PORT = Number(process.env.UI_RELAY_PORT || 3080)
const UPSTREAM_HOST = process.env.UI_UPSTREAM_HOST || 'agent'
const UPSTREAM_PORT = Number(process.env.UI_UPSTREAM_PORT || 3080)

const server = net.createServer((client) => {
  const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST)

  upstream.on('connect', () => {
    upstream.pipe(client)
  })

  client.on('data', (chunk) => {
    if (!upstream.destroyed && upstream.writable) upstream.write(chunk)
  })

  const close = () => {
    client.destroy()
    upstream.destroy()
  }

  client.on('error', close)
  client.on('close', () => upstream.destroy())
  upstream.on('error', () => {
    // Agent not up (yet): drop this connection; the client (browser/runner) retries.
    client.destroy()
  })
  upstream.on('close', () => client.destroy())
})

server.on('listening', () => {
  emit('conn', {event: 'ui-relay-listen', host: LISTEN_HOST, port: LISTEN_PORT, upstream: `${UPSTREAM_HOST}:${UPSTREAM_PORT}`})
})

server.on('error', (err) => {
  console.error(JSON.stringify({event: 'ui-relay-error', message: err.message}))
})

server.listen(LISTEN_PORT, LISTEN_HOST)
