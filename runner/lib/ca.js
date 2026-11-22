import {existsSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {genCa} from '#runner/wrappers/openssl.js'

const DAYS = 3650 // long-lived internal CA (agent trust stays valid across restarts)

// The box-local CA dir, <box>/.slopbox/ca/; generated once, reused to keep agent trust valid.
export function caDir(box) {
  return join(box.host.state_path, 'ca')
}

/*
 * Returns {key, cert} PEM strings for the box's internal CA, generating it on first use
 * and reusing it thereafter so the agent's trust stays valid across restarts.
 */
export async function ensureBoxCa(box) {
  const dir = caDir(box)
  const keyPath = join(dir, 'ca.key')
  const certPath = join(dir, 'ca.crt')

  if (existsSync(keyPath) && existsSync(certPath)) {
    return {key: await readFile(keyPath, 'utf8'), cert: await readFile(certPath, 'utf8')}
  }

  await mkdir(dir, {recursive: true, mode: 0o700})
  await genCa({
    keyOut: keyPath,
    certOut: certPath,
    days: DAYS,
    subject: '/CN=slopbox-internal-ca'
  })

  return {key: await readFile(keyPath, 'utf8'), cert: await readFile(certPath, 'utf8')}
}
