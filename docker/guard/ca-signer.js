/*
 * Per-SNI leaf-certificate minting for the TLS interceptor.
 *
 * The guard holds the box's internal CA (key + cert, decrypted from the sealed secret
 * payload). For each intercepted SNI it mints a fresh leaf certificate signed by that CA,
 * so the agent — which trusts only the CA's public cert — accepts the forged handshake.
 * Leaf certs are cached per servername for the process lifetime.
 *
 * Upstream (client) trust is intentionally left to Node's default system CA bundle, so the
 * real origin is verified normally; no explicit UPSTREAM_CA is needed.
 */

import forge from 'node-forge'

function parsePrivateKey(pem) {
  return forge.pki.privateKeyFromPem(pem)
}

function parseCert(pem) {
  return forge.pki.certificateFromPem(pem)
}

// A long-running signer bound to one CA. Returns a class/closure minting leaf certs.
export function createCaSigner(ca) {
  if (!ca || !ca.key || !ca.cert) return null

  const caKey = parsePrivateKey(ca.key)
  const caCert = parseCert(ca.cert)
  const cache = new Map() // servername -> {cert, key} PEM strings

  function serialize(params) {
    return params.replace(/\r+\n/g, '\n')
  }

  // Serial number as derived from a timestamp + a counter so two mintings in the same ms never collide.
  let nonce = 0
  function serial() {
    const buf = Buffer.alloc(20)
    buf.writeUInt32BE(Math.floor(Date.now() / 1000), 0)
    buf.writeUInt32BE(++nonce, 4)
    // Fill the rest with randomness so serials are unpredictable (best practice).
    forge.random.getBytesSync(12).split('').forEach((c, i) => {
      buf[8 + i] = c.charCodeAt(0)
    })
    return buf.toString('hex')
  }

  return {
    hasMaterial: true,
    // Mint (or return a cached) leaf cert for a hostname; returns PEM {cert, key}.
    certFor(servername) {
      if (cache.has(servername)) return cache.get(servername)

      const keys = forge.pki.rsa.generateKeyPair(2048)
      const cert = forge.pki.createCertificate()
      cert.publicKey = keys.publicKey
      cert.serialNumber = serial()
      cert.validity.notBefore = new Date(Date.now() - 60000)
      cert.validity.notAfter = new Date(Date.now() + 30 * 24 * 3600 * 1000) // +30 days

      const attrs = [{name: 'commonName', value: servername}]
      cert.setSubject(attrs)
      cert.setIssuer(caCert.subject.attributes)

      cert.setExtensions([
        {name: 'basicConstraints', cA: false},
        {name: 'keyUsage', digitalSignature: true, keyEncipherment: true},
        {name: 'extKeyUsage', serverAuth: true},
        {name: 'subjectAltName', altNames: [{type: 2, value: servername}]} // type 2 = DNS
      ])

      cert.sign(caKey, forge.md.sha256.create())

      const out = {
        cert: serialize(forge.pki.certificateToPem(cert)),
        key: serialize(forge.pki.privateKeyToPem(keys.privateKey))
      }
      cache.set(servername, out)
      return out
    }
  }
}
