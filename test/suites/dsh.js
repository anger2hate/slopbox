import {existsSync, statSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {createDecipheriv} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it, vi} from 'vitest'

import {parse, stringify} from 'yaml'

import {extractToken, waitForToken, seedDshHome, boxDshHome} from '#runner/agent/dsh.js'
import {clone, MASTER_CORDIS_PATCH} from '#test/fixtures.js'

async function tempDir(prefix = 'slopbox-dsh-') {
  return await mkdtemp(join(tmpdir(), prefix))
}

// Decrypts a sealSecrets() envelope, mirroring the guard's secrets.js decrypt path.
function unseal(blob, keyHex) {
  const [ivHex, tagHex, ciphertext] = blob.split('.')
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), Buffer.from(ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final()
  ]).toString('utf8')
}

// Writes the shared master profile (and optional credentials) the seeding sources from.
async function writeMaster(master, {credentials} = {}) {
  await mkdir(join(master, 'profiles', 'web'), {recursive: true})
  await writeFile(join(master, 'profiles', 'web', 'cordis.patch.yml'), stringify(clone(MASTER_CORDIS_PATCH)))

  if (credentials) {
    await writeFile(join(master, '.credentials.yaml'), credentials)
  }
}

describe('extractToken', () => {
  it('pulls the token out of a dsh web: URL line', () => {
    const logs = [
      'dsh web: fake log call',
      'dsh web: http://127.0.0.1:3080/?token=abc_123-XYZ',
      'some other log line'
    ].join('\n')

    expect(extractToken(logs)).toBe('abc_123-XYZ')
  })

  it('uses the most recent dsh web: line', () => {
    const logs = [
      'dsh web: http://127.0.0.1:3080/?token=old_token',
      'dsh web: http://127.0.0.1:3080/?token=new_token'
    ].join('\n')

    expect(extractToken(logs)).toBe('new_token')
  })

  it('ignores tokens on lines that are not dsh web: lines', () => {
    expect(extractToken('token=not_dsh')).toBeNull()
  })

  it('returns null when no URL line has been printed', () => {
    expect(extractToken('dsh-entrypoint: more logs')).toBeNull()
    expect(extractToken(null)).toBeNull()
    expect(extractToken(undefined)).toBeNull()
  })
})

describe('waitForToken', () => {
  const boxStub = {composeFile: '/repo/docker/compose.yml', project: 'slopbox_box-00000000', service: 'agent'}

  it('returns the token as soon as it appears in the logs', async () => {
    let calls = 0
    const fakeLogs = async () => {
      calls += 1
      return calls >= 2 ? 'dsh web: http://127.0.0.1:3080/?token=tok123' : 'booting...'
    }

    await expect(waitForToken(boxStub, {readLogs: fakeLogs, intervalMs: 1})).resolves.toBe('tok123')
    expect(calls).toBe(2)
  })

  it('returns null when the token never appears', async () => {
    const fakeLogs = async () => 'booting...'

    await expect(waitForToken(boxStub, {readLogs: fakeLogs, timeoutMs: 10, intervalMs: 2})).resolves.toBeNull()
  })

  it('keeps polling while the logs are unavailable', async () => {
    let calls = 0
    const fakeLogs = async () => {
      calls += 1
      if (calls === 1) throw new Error('no logs yet')
      return 'dsh web: http://127.0.0.1:3080/?token=tok123'
    }

    await expect(waitForToken(boxStub, {readLogs: fakeLogs, intervalMs: 1})).resolves.toBe('tok123')
  })
})

describe('boxDshHome', () => {
  it('lives under .slopbox/.dsh', () => {
    expect(boxDshHome({path: '/data/my-box'})).toBe('/data/my-box/.slopbox/.dsh')
  })
})

describe('seedDshHome', () => {
  it('copies the master profile and returns the encoded credentials', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)
      await writeMaster(master, {
        credentials: 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n  MODAL_API_KEY: real-modal-key\n'
      })

      const {secretsBlob, secretsKey, refs} = await seedDshHome({path: box, workdir: '/my-box'})

      // The payload is AES-256-GCM-encrypted (secretsBlob) with a separate key; the plaintext is recovered only on the guard side with that key, and the key file is written owner-only.
      const decoded = JSON.parse(unseal(secretsBlob, secretsKey))
      expect(decoded.credentials.version).toBe(1)
      expect(decoded.credentials.refs.DEEPINFRA_API_KEY).toBe('real-deepinfra-key')
      expect(decoded.credentials.refs.MODAL_API_KEY).toBe('real-modal-key')
      expect(refs.DEEPINFRA_API_KEY).toBe('real-deepinfra-key')
      expect(refs.MODAL_API_KEY).toBe('real-modal-key')

      // The box's internal CA rides the same encrypted channel (key + cert); the public cert is also written to the box's ca/ dir for the agent to mount and trust.
      expect(decoded.ca.key).toContain('PRIVATE KEY')
      expect(decoded.ca.cert).toContain('CERTIFICATE')
      expect(statSync(join(box, '.slopbox', 'ca', 'ca.crt')).mode & 0o777).toBe(0o644)
      expect(await readFile(join(box, '.slopbox', 'ca', 'ca.key'), 'utf8')).toContain('PRIVATE KEY')

      // The AES key is written to the box (owner-only) for the guard to mount and delete-on-use.
      expect(await readFile(join(box, '.slopbox', 'secrets.key'), 'utf8')).toBe(`${secretsKey}\n`)
      expect(statSync(join(box, '.slopbox', 'secrets.key')).mode & 0o777).toBe(0o600)

      // The master profile is copied into the box's dsh home verbatim (no provider rewrite).
      const agentPatch = parse(
        await readFile(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
      )
      expect(agentPatch).toEqual(MASTER_CORDIS_PATCH)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('seeds even when the master has no profiles or credentials', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      const {secretsBlob, secretsKey} = await seedDshHome({path: box, workdir: '/my-box'})

      const emptyDecoded = JSON.parse(unseal(secretsBlob, secretsKey))
      expect(emptyDecoded.credentials).toEqual({})
      expect(emptyDecoded.ca.key).toContain('PRIVATE KEY')
      expect(emptyDecoded.ca.cert).toContain('CERTIFICATE')

      expect(existsSync(join(box, '.slopbox', '.dsh', 'profiles'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', '.dsh', 'storages', 'workspace.json'))).toBe(true)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('does not overwrite an existing workspace.json', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)
      const dir = join(box, '.slopbox', '.dsh', 'storages')
      await mkdir(dir, {recursive: true})
      const existing = '{"keep": true}\n'
      await writeFile(join(dir, 'workspace.json'), existing)

      await seedDshHome({path: box, workdir: '/my-box'})

      expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe(existing)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})

describe('seedDshHome services wiring', () => {
  /* MASTER_PATCH: a master profile the runner copies verbatim. The runner must NOT touch any
     field — not apiKeyEnv, not baseURL, not models. */
  const MASTER_PATCH = [
    {
      id: 'llm-pi-ai',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: {
        providers: {
          deepinfra: {
            displayName: 'deepinfra',
            apiKeyEnv: 'SLOPBOX_PROXY_KEY',
            api: 'openai-completions',
            baseURL: 'https://api.deepinfra.com/v1/openai',
            models: [{id: 'm1', name: 'm1'}]
          }
        }
      }
    }
  ]

  async function writeBox(box, master) {
    // config.yml declaring the deepinfra service, pointing at a credential file in the box.
    await mkdir(join(box, '.slopbox'), {recursive: true})
    await writeFile(join(box, '.slopbox', 'config.yml'), stringify({services: {
      deepinfra: {
        endpoint: 'https://api.deepinfra.com',
        credentials: {path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
        proxy_secret: 'this-is-fake'
      }
    }}))
    await writeFile(join(box, '.credentials.yaml'), 'refs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')

    await mkdir(join(master, 'profiles', 'web'), {recursive: true})
    await writeFile(join(master, 'profiles', 'web', 'cordis.patch.yml'), stringify(MASTER_PATCH))
  }

  it('ships the resolved services but copies the profile and credentials verbatim', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)
      await writeBox(box, master)
      const result = await seedDshHome({path: box, workdir: '/my-box'})

      // The sealed payload carries the resolved allowlist (hostname + real key + fake).
      const decoded = JSON.parse(unseal(result.secretsBlob, result.secretsKey))
      expect(decoded.services).toEqual([{
        name: 'deepinfra',
        endpoint: 'https://api.deepinfra.com',
        hostname: 'api.deepinfra.com',
        auth: 'header',
        apiKeyEnv: 'DEEPINFRA_API_KEY',
        proxySecret: 'this-is-fake',
        key: 'real-deepinfra-key'
      }])

      // The master profile is copied verbatim — the runner modifies neither apiKeyEnv nor baseURL.
      const patch = parse(await readFile(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.patch.yml'), 'utf8'))
      expect(patch).toEqual(MASTER_PATCH)

      // The runner does NOT synthesize or copy an agent .credentials.yaml.
      expect(existsSync(join(box, '.slopbox', '.dsh', '.credentials.yaml'))).toBe(false)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})
