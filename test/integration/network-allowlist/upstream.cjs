const {createHash} = require('node:crypto')
const {readFileSync} = require('node:fs')
const http = require('node:http')
const https = require('node:https')

function inspect(req, res) {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    if (req.url === '/redirect') {
      res.writeHead(302, {location: 'http://other.test/final'})
      res.end()
      return
    }
    if (req.url === '/stream') {
      res.writeHead(200, {'content-type': 'text/plain'})
      res.write('start\n')
      setTimeout(() => res.write('middle\n'), 75)
      setTimeout(() => res.end('end\n'), 150)
      return
    }
    if (req.url === '/echo') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'x-body-sha256': createHash('sha256').update(body).digest('hex'),
        'x-request-marker': String(req.headers['x-request-marker'] ?? '')
      })
      res.end(body)
      return
    }
    res.writeHead(200, {'content-type': 'application/json'})
    res.end(JSON.stringify({
      authorization: req.headers.authorization ?? null,
      host: req.headers.host ?? null,
      method: req.method,
      marker: req.headers['x-request-marker'] ?? null,
      url: req.url
    }))
  })
}

http.createServer(onRequest).listen(80, '0.0.0.0')
http.createServer(onRequest).listen(8000, '0.0.0.0')
http.createServer(onRequest).listen(9000, '0.0.0.0')
https.createServer({
  key: readFileSync('/run/upstream/tls.key'),
  cert: readFileSync('/run/upstream/tls.crt')
}, onRequest).listen(443, '0.0.0.0')

console.log('upstream listening on 80, 443, 8000, and 9000')
