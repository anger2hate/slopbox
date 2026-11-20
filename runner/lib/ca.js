import {existsSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {genCa} from '#runner/wrappers/openssl.js'

const DAYS = 3650 // long-lived internal CA (agent trust stays valid across restarts)

// A box-local CA lives at <box>/.slopbox/ca/ (ca.key + ca.crt). It is generated once and reused on subsequent starts so the agent's trust store remains valid. `box` is the resolved box-facts object; the config dir is read off `box.host.config_dir`.
export function caDir(box) {
  return join(box.host.config_dir, 'ca')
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
