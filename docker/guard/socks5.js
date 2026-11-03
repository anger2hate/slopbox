/*
 * Minimal SOCKS5 proxy (RFC 1928) for the guard.
 *
 * redsocks is a *transparent-to-SOCKS* redirector: it recovers the original
 * destination (SO_ORIGINAL_DST, preserved by iptables REDIRECT) and then hands
 * the connection to a SOCKS/HTTP proxy that performs the real outbound dial.
 * This server is that proxy: it accepts redsocks' SOCKS5 CONNECT for the real
 * destination and dials it directly out of the guard's egress leg (guard-egress
 * in compose.yml) — the single chokepoint for arbitrary TCP.
 *
 * CONNECT-only, no authentication: it listens on loopback where only redsocks
 * (in the same container) can reach it, so no auth is needed. UDP ASSOCIATE and
 * BIND are intentionally unimplemented (not required for transparent TCP).
 */

import net from 'node:net'

import {emit} from './logger.js'

const HOST = process.env.SOCKS5_HOST || '127.0.0.1'
const PORT = Number(process.env.SOCKS5_PORT || 1080)

const server = net.createServer((client) => {
  let upstream = null
  let closed = false

  const teardown = () => {
    if (closed) return
    closed = true
    if (upstream) upstream.destroy()
    client.destroy()
  }

  client.on('error', teardown)
  client.setNoDelay(true)

  client.once('data', (buf) => {
    // Greeting: [version=0x05, nmethods, methods...]. Choose "no auth" (0x00).
    if (buf.length < 2 || buf[0] !== 0x05) return teardown()
    const nmethods = buf[1]
    if (buf.length < 2 + nmethods) return teardown()
    const hasNoAuth = buf.subarray(2, 2 + nmethods).includes(0x00)
    if (!hasNoAuth) {
      client.end(Buffer.from([0x05, 0xff])) // no acceptable method
      return
    }
    client.write(Buffer.from([0x05, 0x00]))

    client.once('data', (req) => {
      // Request: [ver, cmd, rsv, atyp, addr/domain/ip..., port]. cmd 0x01 = CONNECT.
      if (req.length < 4 || req[0] !== 0x05 || req[1] !== 0x01) {
        client.end(Buffer.from([0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        return
      }

      let host
      let off
      const atyp = req[3]
      if (atyp === 0x01) {
        // IPv4
        if (req.length < 4 + 4 + 2) return teardown()
        host = `${req[4]}.${req[5]}.${req[6]}.${req[7]}`
        off = 4 + 4
      } else if (atyp === 0x04) {
        // IPv6
        if (req.length < 4 + 16 + 2) return teardown()
        const parts = []
        for (let i = 0; i < 16; i += 2) parts.push(req.readUInt16BE(4 + i).toString(16))
        host = parts.join(':')
        off = 4 + 16
      } else if (atyp === 0x03) {
        // Domain
        const len = req[4]
        if (req.length < 5 + len + 2) return teardown()
        host = req.subarray(5, 5 + len).toString('utf8')
        off = 5 + len
      } else {
        client.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        return
      }

      const port = req.readUInt16BE(off)

      upstream = net.connect({host, port}, () => {
        // Reply success (bound addr 0.0.0.0:0), then relay.
        client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        upstream.pipe(client)
      })

      upstream.on('error', () => {
        // Report a general failure (0x01) and drop.
        client.end(Buffer.from([0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        teardown()
      })
      upstream.on('data', (chunk) => client.write(chunk))
      client.on('data', (chunk) => {
        if (upstream && !upstream.destroyed) upstream.write(chunk)
      })
      emit('conn', {event: 'connect', host, port})
    })
  })
})

server.on('listening', () => {
  emit('conn', {event: 'socks5-listen', host: HOST, port: PORT})
})

server.on('error', (err) => {
  console.error(JSON.stringify({event: 'socks5-error', message: err.message}))
})

server.listen(PORT, HOST)
