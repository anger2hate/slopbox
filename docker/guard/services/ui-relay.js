/*
 * Raw TCP relay exposing the agent's dsh UI (HTTP + websocket) to the host. The agent is on
 * the internal `sandbox_net` (no host port publish), so the guard publishes the port and pipes
 * bytes to the agent. See docs/guard-services/egress.md.
 */

import net from 'node:net'

import {emit} from '../util/logger.js'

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
