const assert = require('node:assert/strict')
const dns = require('node:dns/promises')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')

const FAKE = 'Bearer fake-network-token-1234567890'
const REAL = 'Bearer real-api-token-0987654321'
const mode = process.env.MODE || 'off'

function request(url, {method = 'GET', body, authorization = FAKE, marker} = {}) {
  return new Promise((resolve, reject) => {
    const transport = new URL(url).protocol === 'https:' ? https : http
    const req = transport.request(url, {
      method,
      headers: {
        authorization,
        ...(body ? {'content-length': body.length} : {}),
        ...(marker ? {'x-request-marker': marker} : {})
      }
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({
        body: Buffer.concat(chunks),
        chunks: chunks.length,
        headers: res.headers,
        status: res.statusCode
      }))
    })
    req.setTimeout(4000, () => req.destroy(new Error(`timeout: ${url}`)))
    req.on('error', reject)
    if (body) {
      req.write(body.subarray(0, Math.min(19, body.length)))
      req.end(body.subarray(Math.min(19, body.length)))
    } else {
      req.end()
    }
  })
}

async function expectFailure(url) {
  let response
  try {
    response = await request(url)
  } catch {
    return
  }
  throw new Error(`expected denial but received HTTP ${response.status}: ${url}`)
}

async function withoutHostHeader(address) {
  await new Promise((resolve, reject) => {
    const socket = net.connect({host: address, port: 80})
    let response = ''
    socket.setTimeout(3000, () => socket.destroy())
    socket.on('connect', () => socket.write('GET / HTTP/1.1\r\nConnection: close\r\n\r\n'))
    socket.on('data', (chunk) => { response += chunk.toString() })
    socket.on('error', () => resolve())
    socket.on('close', () => {
      try {
        assert.equal(response, '')
        resolve()
      } catch (err) {
        reject(err)
      }
    })
  })
}

const payload = Buffer.concat([
  Buffer.from('titanic-network-payload\0', 'utf8'),
  Buffer.from(Array.from({length: 256}, (_, index) => index)),
  Buffer.alloc(128 * 1024, 0xa5)
])

async function verifyPreservedRequest(url) {
  const gateResponse = await request(url, {
    method: 'POST',
    body: payload,
    marker: 'named-backups-preserved'
  })
  assert.equal(gateResponse.status, 200)
  assert.equal(gateResponse.body.equals(payload), true)
  assert.equal(gateResponse.headers['x-request-marker'], 'named-backups-preserved')
  return gateResponse.headers['x-body-sha256']
}

async function offChecks() {
  const customEcho = await verifyPreservedRequest('http://plain.test:8000/echo')
  const webEcho = await verifyPreservedRequest('http://web.test/echo')
  assert.match(customEcho, /^[a-f0-9]{64}$/)
  assert.equal(webEcho, customEcho)

  const stream = await request('http://plain.test:8000/stream')
  assert.equal(stream.status, 200)
  assert.equal(stream.body.toString(), 'start\nmiddle\nend\n')
  assert.ok(stream.chunks >= 2, 'response was not exercised as a stream')

  const web = await request('http://web.test/inspect')
  assert.equal(web.status, 200)
  assert.equal(web.body.toString(), JSON.stringify({
    authorization: FAKE,
    host: 'web.test',
    method: 'GET',
    marker: null,
    url: '/inspect'
  }))

  const secure = await request('https://secure.test/inspect')
  assert.equal(secure.status, 200)
  assert.equal(JSON.parse(secure.body).authorization, FAKE)

  const api = await request('https://api.test/inspect')
  assert.equal(api.status, 200)
  assert.equal(JSON.parse(api.body).authorization, REAL)

  const redirect = await request('http://web.test/redirect')
  assert.equal(redirect.status, 302)
  await expectFailure(redirect.headers.location)

  await expectFailure('http://other.test/inspect')
  await expectFailure('https://other.test/inspect')
  await expectFailure('http://sub.web.test/inspect')
  await expectFailure('https://sub.web.test/inspect')
  await expectFailure('http://plain.test:9000/inspect')
  await expectFailure('http://blocked.test/inspect')
  await expectFailure('https://blocked.test/inspect')
  await expectFailure('http://blocked.test:8000/inspect')
  await withoutHostHeader('other.test')

  const addresses = await dns.resolve4('web.test')
  assert.ok(addresses.length > 0)
  await assert.rejects(dns.resolve4('sub.web.test'))
  await assert.rejects(dns.resolve4('unlisted.invalid'))
}

async function onChecks() {
  const redirect = await request('http://other.test/inspect')
  assert.equal(redirect.status, 301)
  assert.equal(redirect.headers.location, 'https://other.test/')

  const httpsResponse = await request('https://other.test/inspect')
  assert.equal(httpsResponse.status, 200)
  assert.equal(JSON.parse(httpsResponse.body).authorization, FAKE)

  const custom = await request('http://plain.test:9000/inspect')
  assert.equal(custom.status, 200)
  const api = await request('https://api.test/inspect')
  assert.equal(JSON.parse(api.body).authorization, REAL)
}

async function main() {
  if (mode === 'off') await offChecks()
  else await onChecks()
  process.stdout.write(`agent ${mode} checks passed\n`)
}

main().catch((err) => {
  process.stderr.write(`${err.stack}\n`)
  process.exitCode = 1
})
