
# Egress Proxy

These are the main characteristics of this feature:

* The `agent` container should not have direct egress access to the open network.
* I want to make the `guard` container the egress proxy for the `agent` container.
* I also want the `guard` container to resolve dns queries for the `agent` container.
* The `guard` container should log all DNS names that is resolves on behalf of the `agent` container and it should log all IP addresses accessed by the `agent` container.

Here are my thoughts in terms of code:

```js
/*
 * DNS and SNI proxies running in the `guard` container.
 */

import net from 'net'
import { promises as dns } from 'dns'
import dns2 from 'dns2'
import sni from 'sni'

const GUARD_IP = '172.30.0.10'

// ==========================================
// 1. DNS SERVER: Log domains & hijack traffic
// ==========================================
const dnsServer = dns2.createServer({
  udp: true,
  handle: (request, send, rinfo) => {
    const response = dns2.Packet.createResponseFromRequest(request)
    const [ question ] = request.questions
    const domain = question.name

    console.log(`[DNS LOG] Agent requested domain: ${domain}`)

    // Force ALL domains (A records) to route to our SNI proxy
    if (question.type === dns2.Packet.TYPE.A) {
      response.answers.push({
        name: domain,
        type: dns2.Packet.TYPE.A,
        class: dns2.Packet.CLASS.IN,
        ttl: 60,
        address: GUARD_IP
      })
    }
    
    send(response)
  }
})

dnsServer.listen(53, '0.0.0.0', () => {
  console.log('[GUARD] DNS Server listening on UDP 53')
})

// ==========================================
// 2. SNI PROXY: Log real IP & forward traffic
// ==========================================
const sniServer = net.createServer((clientSocket) => {
  clientSocket.once('data', async (data) => {
    try {
      const domain = sni(data)
      if (!domain) {
        console.log('[SNI LOG] Dropped connection: No SNI present')
        return clientSocket.end()
      }

      // Resolve the actual internet IP of the requested domain
      const addresses = await dns.resolve4(domain)
      const realIp = addresses[0]

      console.log(`[CONNECTION LOG] Agent connecting to: ${domain} -> IP: ${realIp}`)

      // Forward traffic to the real destination
      const serverSocket = net.connect(443, realIp, () => {
        serverSocket.write(data) // Forward the TLS Client Hello
        clientSocket.pipe(serverSocket)
        serverSocket.pipe(clientSocket)
      })

      serverSocket.on('error', () => clientSocket.end())
      clientSocket.on('error', () => serverSocket.end())

    } catch (err) {
      console.error('[GUARD] Error routing connection:', err.message)
      clientSocket.end()
    }
  })
})

sniServer.listen(443, '0.0.0.0', () => {
  console.log('[GUARD] SNI Proxy listening on TCP 443')
})
```

And also:

```yaml
networks:
  proxy-net:
    internal: true
    ipam:
      config:
        - subnet: 172.30.0.0/24
  public-net:

services:
  guard:
    build: ./guard 
    networks:
      proxy-net:
        ipv4_address: 172.30.0.10
      public-net:
    # Need to expose UDP 53 so the agent can reach the DNS server
    expose:
      - "53/udp"
      - "443/tcp"

  agent:
    build: ./agent
    networks:
      - proxy-net
    # Force the agent to ask the guard for ALL DNS resolution
    dns:
      - 172.30.0.10
    depends_on:
      - guard
```