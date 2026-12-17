import {existsSync, statSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {createDecipheriv} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll, afterEach, beforeEach, beforeAll, describe, expect, it, vi} from 'vitest'

import {parse, stringify} from 'yaml'

import {extractToken, webUrl, waitForToken, seedDshHome, boxDshHome} from '#runner/agent/dsh.js'
import {seedAgentConfig} from '#runner/agent/credentials.js'
import {sealBoxSecrets, sealSecrets} from '#runner/lib/secrets.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {clone, MASTER_CORDIS_PATCH} from '#test/fixtures.js'
import {configPath, storeDir} from '#runner/resolvers/host.js'

// Stub the runtime docker seam so resolveBox reports clean facts without touching the host.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

// Marker making unlinkSync fail (root ignores chmod'd-dir perms); other fs calls pass through.
const FAIL_UNLINK_MARKER = '__block-unlink__'
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    unlinkSync: (path) => {
      if (typeof path === 'string' && path.includes(FAIL_UNLINK_MARKER)) {
        throw Object.assign(new Error(`permission denied: ${path}`), {code: 'EPERM'})
      }
      return actual.unlinkSync(path)
    }
  }
})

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

// Resolve through the real resolver so api_proxy lands on the box facts, as in up.
async function resolveTestBox(path) {
  return await resolveBox({path})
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

describe('webUrl', () => {
  it('builds the authenticated URL used by output and browser opening', () => {
    expect(webUrl('127.0.0.1:3080', 'abc_123-XYZ')).toBe('http://127.0.0.1:3080/?token=abc_123-XYZ')
  })
})

describe('waitForToken', () => {
  const boxStub = {
    host: {compose_path: '/repo/docker/compose.yaml', project: 'slopbox_box-00000000'},
    agent: {service: 'agent'}
  }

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
    expect(boxDshHome({host: {store_path: '/data/my-box/.slopbox'}})).toBe('/data/my-box/.slopbox/.dsh')
  })
})

describe('seedDshHome', () => {
  it('copies the master profile verbatim (no provider rewrite)', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)
      await writeMaster(master, {
        credentials: 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n  MODAL_API_KEY: real-modal-key\n'
      })

      await seedDshHome({host: {store_path: join(box, '.slopbox')}, agent: {workdir: '/my-box'}})

      // The master profile is copied into the box's dsh home verbatim (no provider rewrite).
      const agentPatch = parse(
        await readFile(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
      )
      expect(agentPatch).toEqual(MASTER_CORDIS_PATCH)

      // Seeding is agent-only: it must NOT seal credentials or write any secret material.
      expect(existsSync(join(box, '.slopbox', 'secrets', 'secrets.key'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', 'secrets'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', 'ca'))).toBe(false)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('seeds a workspace.json even when the master has no profiles or credentials', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      await seedDshHome({host: {store_path: join(box, '.slopbox')}, agent: {workdir: '/my-box'}})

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

      await seedDshHome({host: {store_path: join(box, '.slopbox')}, agent: {workdir: '/my-box'}})

      expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe(existing)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})

describe('sealBoxSecrets', () => {
  // Point the canonical store at a temp dir so resolveBox/seal never write into $HOME.
  let store
  beforeEach(async () => {
    store = await mkdtemp(join(tmpdir(), 'slopbox-dsh-store-'))
    process.env.SLOPBOX_STORE = store
  })
  afterEach(async () => {
    delete process.env.SLOPBOX_STORE
    await rm(store, {recursive: true, force: true})
  })

  it('seals the master credentials and returns them decoded', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)
      await writeMaster(master, {
        credentials: 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n  MODAL_API_KEY: real-modal-key\n'
      })

      const {secretsBlob, secretsKey} = await sealBoxSecrets(await resolveTestBox(box))

      // Payload is AES-256-GCM-encrypted with a separate key; plaintext is recovered guard-side only.
      const decoded = JSON.parse(unseal(secretsBlob, secretsKey))
      expect(decoded.credentials.version).toBe(1)
      expect(decoded.credentials.refs.DEEPINFRA_API_KEY).toBe('real-deepinfra-key')
      expect(decoded.credentials.refs.MODAL_API_KEY).toBe('real-modal-key')

      // AES key lands in the box's secrets/ subdir (0700 dir, 0600 key), guard deletes it on use.
      const secretsDir = join(storeDir(box), 'secrets')
      expect(statSync(secretsDir).mode & 0o777).toBe(0o700)
      expect(await readFile(join(secretsDir, 'secrets.key'), 'utf8')).toBe(`${secretsKey}\n`)
      expect(statSync(join(secretsDir, 'secrets.key')).mode & 0o777).toBe(0o600)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('does not seal the box CA (not a secret, and not sealing\'s job)', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      const {secretsBlob, secretsKey} = await sealBoxSecrets(await resolveTestBox(box))

      const decoded = JSON.parse(unseal(secretsBlob, secretsKey))
      expect(decoded.credentials).toEqual({})
      // The CA is NOT part of the encrypted payload — only real credentials are.
      expect(decoded.ca).toBeUndefined()

      // Sealing no longer provisions the CA; that is up()'s own step.
      expect(existsSync(join(box, '.slopbox', 'ca'))).toBe(false)

      // Sealing never writes agent data into the store.
      expect(existsSync(join(box, '.slopbox', '.dsh', 'storages', 'workspace.json'))).toBe(false)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('resolves api_proxy paired with the secrets: block and seals real key + generated fake', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      // local.yaml: secrets: lift-out + api_proxy with only endpoint (keys pair by name).
      await mkdir(join(configPath(box), '..'), {recursive: true})
      await writeFile(configPath(box), stringify({
        secrets: {
          deepinfra: {
            secret_transform: 'default',
            host: {type: 'yaml', path: join(box, '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'},
            agent: {type: 'yaml', path: join(box, '.slopbox', '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
          }
        },
        api_proxy: {
          deepinfra: {
            endpoint: 'https://api.deepinfra.com'
          }
        }
      }))
      await writeFile(join(box, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')

      const resolved = await resolveTestBox(box)

      // api_proxy pairs by key to the secrets: entry; real key resolved from the host half.
      expect(resolved.api_proxy).toHaveLength(1)
      const service = resolved.api_proxy[0]
      expect(service.key).toBe('real-deepinfra-key')
      expect(service.hostname).toBe('api.deepinfra.com')
      expect(service.api_key_env).toBe('DEEPINFRA_API_KEY')
      expect(service.host.name).toBe('refs.DEEPINFRA_API_KEY')
      expect(service.agent.name).toBe('refs.DEEPINFRA_API_KEY')
      expect(service.secret_transform).toBe('default')
      // No manual literal, so fake starts null; the generated fake is bound at seal time.
      expect(service.fake).toBeNull()

      // Seeding produces the fake store + manifest, and the same fake becomes the bound fake.
      const seeded = await seedAgentConfig(resolved)
      expect(seeded.fakes.get('deepinfra')).toBeTruthy()

      const result = await sealBoxSecrets(resolved, seeded)
      const decoded = JSON.parse(unseal(result.secretsBlob, result.secretsKey))
      expect(decoded.api_proxy[0].fake).toBe(seeded.fakes.get('deepinfra'))
      expect(decoded.api_proxy[0].key).toBe('real-deepinfra-key')
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('resolves an inline api_proxy secret and seals real key + generated fake', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      // local.yaml: api_proxy with an inline secret (host + agent halves, full parity).
      await mkdir(join(configPath(box), '..'), {recursive: true})
      await writeFile(configPath(box), stringify({
        api_proxy: {
          deepinfra: {
            endpoint: 'https://api.deepinfra.com',
            secret: {
              secret_transform: 'default',
              host: {type: 'yaml', path: join(box, '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'},
              agent: {type: 'yaml', path: join(box, '.slopbox', '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
            }
          }
        }
      }))
      await writeFile(join(box, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')

      const resolved = await resolveTestBox(box)

      expect(resolved.api_proxy).toHaveLength(1)
      const service = resolved.api_proxy[0]
      expect(service.key).toBe('real-deepinfra-key')
      expect(service.hostname).toBe('api.deepinfra.com')
      expect(service.host.name).toBe('refs.DEEPINFRA_API_KEY')
      expect(service.agent.name).toBe('refs.DEEPINFRA_API_KEY')
      expect(service.secret_transform).toBe('default')
      expect(service.fake).toBeNull()

      const seeded = await seedAgentConfig(resolved)
      expect(seeded.fakes.get('deepinfra')).toBeTruthy()

      const result = await sealBoxSecrets(resolved, seeded)
      const decoded = JSON.parse(unseal(result.secretsBlob, result.secretsKey))
      expect(decoded.api_proxy[0].fake).toBe(seeded.fakes.get('deepinfra'))
      expect(decoded.api_proxy[0].key).toBe('real-deepinfra-key')
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('generates fakes into the canonical manifest (no host-side store write)', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      await mkdir(join(configPath(box), '..'), {recursive: true})
      await writeFile(configPath(box), stringify({
        secrets: {
          deepinfra: {
            host: {path: join(box, '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'},
            agent: {path: join(box, '.slopbox', '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
          }
        },
        api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}
      }))
      await writeFile(join(box, '.credentials.yaml'), 'refs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')

      const resolved = await resolveTestBox(box)

      const {manifest, fakes} = await seedAgentConfig(resolved)

      // Fake rides inline in each manifest entry, keyed by service name (mode 0644, mountable).
      expect(manifest.secrets.deepinfra.fake).toBe(fakes.get('deepinfra'))

      // Placement is the entrypoint's job: the runner must NOT write the agent store itself.
      expect(existsSync(join(storeDir(box), '.dsh', '.credentials.yaml'))).toBe(false)

      // Manifest is canonical verbose two-sided, with the generated fake folded in.
      expect(manifest.secrets.deepinfra).toMatchObject({
        secret_transform: 'default',
        host: {path: join(box, '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'},
        agent: {path: join(box, '.slopbox', '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
      })
      expect(manifest.secrets.deepinfra.fake).toBeTruthy()
      const manifestOnDisk = JSON.parse(await readFile(join(storeDir(box), 'agent', 'manifest.json'), 'utf8'))
      expect(manifestOnDisk).toEqual(manifest)

      // Re-seeding rotates the fake: every `up` generates a fresh token (no persistence).
      const again = await seedAgentConfig(resolved)
      expect(again.fakes.get('deepinfra')).not.toBe(fakes.get('deepinfra'))
      expect(again.fakes.get('deepinfra')).toBeTruthy()
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('records a generated fake for the apiKeyEnv name even without host-side real-key source', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      await mkdir(join(configPath(box), '..'), {recursive: true})
      await writeFile(configPath(box), stringify({
        secrets: {
          deepinfra: {
            host: {path: join(box, '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'},
            agent: {path: join(box, '.slopbox', '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
          }
        },
        api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}
      }))
      await writeFile(join(box, '.credentials.yaml'), 'refs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')

      const resolved = await resolveTestBox(box)
      const {manifest, fakes} = await seedAgentConfig(resolved)

      // Runner always mints a fresh fake keyed by service name; placement overwrites whatever was there.
      expect(fakes.get('deepinfra')).toBeTruthy()
      expect(manifest.secrets.deepinfra.fake).toBe(fakes.get('deepinfra'))
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})

describe('seedAgentConfig (fresh install)', () => {
  let store
  beforeEach(async () => {
    store = await mkdtemp(join(tmpdir(), 'slopbox-fresh-store-'))
    process.env.SLOPBOX_STORE = store
  })
  afterEach(async () => {
    delete process.env.SLOPBOX_STORE
    await rm(store, {recursive: true, force: true})
  })

  it('generates agent/manifest.json (with fakes inline) from cordis.patch.yml even with no local.yaml', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      // No local config at all (the canonical fresh install). Only a master profile exists.
      await writeMaster(master, {
        credentials: 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n  MODAL_API_KEY: real-modal-key\n'
      })

      const resolved = await resolveTestBox(box)
      expect(resolved.api_proxy).toHaveLength(0)

      const seeded = await seedAgentConfig(resolved)
      const {manifest, fakes, services} = seeded

      // The manifest is produced from the patch's provider blocks (deepinfra + modal).
      expect(existsSync(join(storeDir(box), 'agent', 'manifest.json'))).toBe(true)
      expect(manifest.secrets).toHaveProperty('deepinfra')
      expect(manifest.secrets).toHaveProperty('modal')

      // Auto-derived: host half defaults to the master store; agent half names the apiKeyEnv slot.
      expect(manifest.secrets.deepinfra.agent.name).toBe('refs.DEEPINFRA_API_KEY')
      // agent.path is container-resolved (NOT a host path) — the entrypoint's placement source of truth.
      expect(manifest.secrets.deepinfra.agent.path).toBe('~/.slopbox/dsh/default/.credentials.yaml')
      expect(manifest.secrets.deepinfra.host).toEqual({
        type: 'yaml',
        path: '~/.slopbox/dsh/default/.credentials.yaml',
        name: 'refs.DEEPINFRA_API_KEY'
      })
      expect(manifest.secrets.modal.agent.name).toBe('refs.MODAL_API_KEY')

      // Services auto-derive endpoint/hostname from the patch's baseURL; no api_proxy decl needed.
      const deepinfraService = services.find((s) => s.name === 'deepinfra')
      expect(deepinfraService.hostname).toBe('api.deepinfra.com')
      expect(deepinfraService.endpoint).toBe('https://api.deepinfra.com')
      expect(deepinfraService.host.name).toBe('refs.DEEPINFRA_API_KEY')

      // Manifest carries derived api_proxy (allowlist/swap table) — the file is self-contained.
      expect(manifest.api_proxy).toMatchObject({
        deepinfra: {endpoint: 'https://api.deepinfra.com'},
        modal: {endpoint: 'https://api.modal.com'}
      })

      // Both slots got a generated fake (deepinfra + modal from MASTER_CORDIS_PATCH).
      expect(fakes.get('deepinfra')).toBeTruthy()
      expect(fakes.get('modal')).toBeTruthy()

      // Fakes ride inline in the manifest, keyed by service name (plain non-secret 0644 file).
      expect(manifest.secrets.deepinfra.fake).toBe(fakes.get('deepinfra'))
      expect(manifest.secrets.modal.fake).toBe(fakes.get('modal'))
      const manifestOnDisk = JSON.parse(await readFile(join(storeDir(box), 'agent', 'manifest.json'), 'utf8'))
      expect(manifestOnDisk.secrets.deepinfra.fake).toBe(fakes.get('deepinfra'))
      expect(manifestOnDisk.secrets.modal.fake).toBe(fakes.get('modal'))

      // Placement is the entrypoint's job: the runner must NOT write the agent store itself.
      expect(existsSync(join(storeDir(box), '.dsh', '.credentials.yaml'))).toBe(false)

      // Sealing pulls the real key from the master store and binds the fake, proving proxy + swap works.
      const sealed = await sealBoxSecrets(resolved, seeded)
      const decoded = JSON.parse(unseal(sealed.secretsBlob, sealed.secretsKey))
      const deepinfraSealed = decoded.api_proxy.find((s) => s.name === 'deepinfra')
      expect(deepinfraSealed.hostname).toBe('api.deepinfra.com')
      expect(deepinfraSealed.key).toBe('real-deepinfra-key')
      expect(deepinfraSealed.fake).toBe(fakes.get('deepinfra'))
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('emits an empty manifest when no profile and no config exist', async () => {
    const box = await tempDir()
    const master = await tempDir() // no profiles dir at all

    try {
      vi.stubEnv('DSH_HOME_MASTER', master)

      const resolved = await resolveTestBox(box)
      const {manifest, fakes} = await seedAgentConfig(resolved)

      expect(manifest).toEqual({secrets: {}})
      expect(fakes.size).toBe(0)
      expect(existsSync(join(storeDir(box), 'agent', 'manifest.json'))).toBe(true)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})

describe('guard decryptSecrets (fail-closed delete-on-use)', () => {
  // Logger captures GUARD_LOG_DIR at module load; set it to a temp dir before importing the module.
  let guardLogDir
  let decryptSecrets

  beforeAll(async () => {
    guardLogDir = await mkdtemp(join(tmpdir(), 'slopbox-guard-log-'))
    process.env.GUARD_LOG_DIR = guardLogDir
    ;({decryptSecrets} = await import('#guard/util/secrets.js'))
  })

  afterAll(async () => {
    delete process.env.GUARD_LOG_DIR
    await rm(guardLogDir, {recursive: true, force: true})
  })

  afterEach(() => {
    delete process.env.SECRETS_KEY_FILE
    delete process.env.SECRETS_ENCRYPTED
  })

  // Minimal key layout; blockUnlink marks the temp dir so the mocked unlinkSync only throws for it.
  async function writeKeyFile(keyHex, {blockUnlink = false} = {}) {
    const suffix = blockUnlink ? `-${FAIL_UNLINK_MARKER}` : ''
    const keyDir = await mkdtemp(join(tmpdir(), `slopbox-secrets${suffix}-`))
    const keyFile = join(keyDir, 'secrets.key')
    await writeFile(keyFile, `${keyHex}\n`, {mode: 0o600})
    return {keyDir, keyFile}
  }

  it('decrypts and DELETES the key file after first use', async () => {
    const {blob, key: keyHex} = sealSecrets('{"pi":3.14}')
    const {keyDir, keyFile} = await writeKeyFile(keyHex)

    try {
      process.env.SECRETS_KEY_FILE = keyFile
      process.env.SECRETS_ENCRYPTED = blob

      const secrets = decryptSecrets()
      expect(JSON.parse(unseal(blob, keyHex))).toEqual({pi: 3.14})
      expect(secrets.api_proxy).toEqual([])

      // Delete-on-use actually removed the key from disk.
      expect(existsSync(keyFile)).toBe(false)
    } finally {
      await rm(keyDir, {recursive: true, force: true})
    }
  })

  it('fails closed (no credentials) when the key cannot be deleted', async () => {
    const {blob, key: keyHex} = sealSecrets('{"should":"not-run-with-plaintext"}')
    // Key readable, but mocked unlinkSync throws EPERM — raw key stays, so the guard must not use it.
    const {keyDir, keyFile} = await writeKeyFile(keyHex, {blockUnlink: true})

    try {
      process.env.SECRETS_KEY_FILE = keyFile
      process.env.SECRETS_ENCRYPTED = blob

      const secrets = decryptSecrets()
      // Neutral no-credentials shape — the guard starts but fails upstream.
      expect(secrets).toEqual({credentials: {refs: {}}, api_proxy: []})
      // The key file is untouched after the failed delete.
      expect(existsSync(keyFile)).toBe(true)
      expect(await readFile(keyFile, 'utf8')).toBe(`${keyHex}\n`)
    } finally {
      await rm(keyDir, {recursive: true, force: true})
    }
  })
})
