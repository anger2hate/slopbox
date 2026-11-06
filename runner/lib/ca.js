import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

const DAYS = 3650 // long-lived internal CA (agent trust stays valid across restarts)

function execFileP(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err, _stdout, stderr) => {
      if (err) reject(new Error(`${file} ${args.join(' ')} failed: ${String(stderr).trim() || err.message}`))
      else resolve()
    })
  })
}

// A box-local CA lives at <box>/.slopbox/ca/ (ca.key + ca.crt). It is generated once and reused on subsequent starts so the agent's trust store remains valid.
export function caDir(box) {
  return join(box, '.slopbox', 'ca')
}

/*
 * Returns {key, cert} PEM strings for the box's internal CA, generating it (via openssl)
 * on first use and reusing it thereafter. The private key never leaves the runner/guard
 * path; the public cert is also written to <box>/.slopbox/ca/ca.crt for the agent mount.
 */
export async function ensureBoxCa(box) {
  const dir = caDir(box)
  const keyPath = join(dir, 'ca.key')
  const certPath = join(dir, 'ca.crt')

  if (existsSync(keyPath) && existsSync(certPath)) {
    return {key: await readFile(keyPath, 'utf8'), cert: await readFile(certPath, 'utf8')}
  }

  await mkdir(dir, {recursive: true, mode: 0o700})
  await execFileP('openssl', [
    'req', '-x509',
    '-newkey', 'rsa:2048',
    '-nodes',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', String(DAYS),
    '-subj', '/CN=slopbox-internal-ca',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign'
  ])

  return {key: await readFile(keyPath, 'utf8'), cert: await readFile(certPath, 'utf8')}
}
