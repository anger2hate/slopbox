import {existsSync, statSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {createDecipheriv} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {parse, stringify} from 'yaml'

import {PROXY_CREDENTIAL_REF, guardProviderUrl} from '#runner/lib/build.js'
import {seedDshHome, boxDshHome, findLlmEntry, remapProviders} from '#runner/lib/dsh-seed.js'
import {clone, MASTER_CORDIS_PATCH, EXPECTED_PROVIDERS_JSON, expectedAgentPatch} from '#test/fixtures.js'

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-dsh-seed-'))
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

// Writes the shared master profile the seeding sources from.
async function writeMaster(master, {credentials, withAbuser = false} = {}) {
  await mkdir(join(master, 'profiles', 'web'), {recursive: true})

  let patch = clone(MASTER_CORDIS_PATCH)
  if (withAbuser) {
    // Injects a provider missing baseURL/apiKeyEnv to prove it is skipped (not in providers.json).
    patch.find((entry) => entry.id === 'llm-pi-ai').config.providers.abuser = {
      displayName: 'abuser',
      api: 'openai-completions'
    }
  }
  await writeFile(join(master, 'profiles', 'web', 'cordis.patch.yml'), stringify(patch))

  if (credentials) {
    await writeFile(join(master, '.credentials.yaml'), credentials)
  }
}

describe('boxDshHome', () => {
  it('lives under .slopbox/.dsh', () => {
    expect(boxDshHome('/data/my-box')).toBe('/data/my-box/.slopbox/.dsh')
  })
})

describe('findLlmEntry', () => {
  it('finds the llm-pi-ai entry by id', () => {
    const entry = findLlmEntry(MASTER_CORDIS_PATCH)
    expect(entry).toBe(MASTER_CORDIS_PATCH[1])
    expect(entry.id).toBe('llm-pi-ai')
  })

  it('matches by name when id is absent', () => {
    const patch = [{name: '@deepseek-ai/dsh-llm-pi-ai', config: {providers: {}}}]
    expect(findLlmEntry(patch).name).toBe('@deepseek-ai/dsh-llm-pi-ai')
  })

  it('returns null when there is no llm entry', () => {
    expect(findLlmEntry([{id: 'ui-theme', config: {}}])).toBeNull()
    expect(findLlmEntry(null)).toBeNull()
  })
})

describe('remapProviders', () => {
  it('keeps real upstream rows for the guard and rewrites provider URLs for the agent', () => {
    const {guardProviders, agentProviders} = remapProviders(
      MASTER_CORDIS_PATCH.find((entry) => entry.id === 'llm-pi-ai').config.providers
    )

    expect(guardProviders).toEqual(EXPECTED_PROVIDERS_JSON.providers)

    expect(agentProviders.deepinfra.baseURL).toBe(guardProviderUrl('deepinfra'))
    expect(agentProviders.deepinfra.apiKeyEnv).toBe(PROXY_CREDENTIAL_REF)
    expect(agentProviders.deepinfra.displayName).toBe('deepinfra')
    expect(agentProviders.deepinfra.models).toHaveLength(6)

    expect(agentProviders.modal.baseURL).toBe(guardProviderUrl('modal'))
    expect(agentProviders.modal.apiKeyEnv).toBe(PROXY_CREDENTIAL_REF)
  })

  it('skips providers missing apiKeyEnv or baseURL in both outputs', () => {
    const {guardProviders, agentProviders} = remapProviders({
      ok: {apiKeyEnv: 'OK_KEY', baseURL: 'https://ok.example/v1'},
      noKey: {baseURL: 'https://nokey.example/v1'},
      noUrl: {apiKeyEnv: 'NOURL_KEY'}
    })

    expect(Object.keys(guardProviders)).toEqual(['ok'])
    expect(Object.keys(agentProviders)).toEqual(['ok'])
  })
})

describe('seedDshHome', () => {
  it('rewrites the agent patch, writes providers.json, and returns the encoded credentials', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      await writeMaster(master, {
        credentials: 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n  MODAL_API_KEY: real-modal-key\n'
      })

      const {proxyKey, secretsBlob, secretsKey, refs} = await seedDshHome(box, '/my-box', master)

      // The real keys never appear in the box; only the fake token does, under the shared proxy ref.
      expect(proxyKey).toMatch(/^[A-Za-z0-9_-]+$/)
      const creds = parse(await readFile(join(box, '.slopbox', '.dsh', '.credentials.yaml'), 'utf8'))
      expect(creds.version).toBe(1)
      expect(creds.refs).toEqual({[PROXY_CREDENTIAL_REF]: proxyKey})
      expect(statSync(join(box, '.slopbox', '.dsh', '.credentials.yaml')).mode & 0o777).toBe(0o600)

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

      // The guard's routing table holds the real upstream rows.
      const providersJson = JSON.parse(
        await readFile(join(box, '.slopbox', '.dsh', 'providers.json'), 'utf8')
      )
      expect(providersJson).toEqual(EXPECTED_PROVIDERS_JSON)

      // The box's own profile patch is rewritten to route every provider through the guard.
      const agentPatch = parse(
        await readFile(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
      )
      expect(agentPatch).toEqual(expectedAgentPatch())
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('skips providers without apiKeyEnv/baseURL when seeding', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      await writeMaster(master, {withAbuser: true})
      await seedDshHome(box, '/my-box', master)

      const providersJson = JSON.parse(
        await readFile(join(box, '.slopbox', '.dsh', 'providers.json'), 'utf8')
      )
      expect(Object.keys(providersJson.providers)).toEqual(['deepinfra', 'modal'])
      expect(providersJson.providers.abuser).toBeUndefined()

      const agentPatch = parse(
        await readFile(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
      )
      const llm = agentPatch.find((entry) => entry.id === 'llm-pi-ai')
      expect(Object.keys(llm.config.providers)).toEqual(['deepinfra', 'modal'])
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('seeds a fake credential even when the master has no profiles or credentials', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      const {proxyKey, secretsBlob, secretsKey} = await seedDshHome(box, '/my-box', master)

      expect(proxyKey).toMatch(/^[A-Za-z0-9_-]+$/)
      const emptyDecoded = JSON.parse(unseal(secretsBlob, secretsKey))
      expect(emptyDecoded.credentials).toEqual({})
      expect(emptyDecoded.ca.key).toContain('PRIVATE KEY')
      expect(emptyDecoded.ca.cert).toContain('CERTIFICATE')

      expect(existsSync(join(box, '.slopbox', '.dsh', 'profiles'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', '.dsh', 'providers.json'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', '.dsh', 'storages', 'workspace.json'))).toBe(true)

      const creds = parse(await readFile(join(box, '.slopbox', '.dsh', '.credentials.yaml'), 'utf8'))
      expect(creds.refs).toEqual({[PROXY_CREDENTIAL_REF]: proxyKey})
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('does not overwrite an existing workspace.json', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      const dir = join(box, '.slopbox', '.dsh', 'storages')
      await mkdir(dir, {recursive: true})
      const existing = '{"keep": true}\n'
      await writeFile(join(dir, 'workspace.json'), existing)

      await seedDshHome(box, '/my-box', master)

      expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe(existing)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('reuses the seeded proxy token on re-run instead of regenerating', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      await writeMaster(master)
      const first = await seedDshHome(box, '/my-box', master)
      const second = await seedDshHome(box, '/my-box', master)

      expect(second.proxyKey).toBe(first.proxyKey)

      const creds = parse(await readFile(join(box, '.slopbox', '.dsh', '.credentials.yaml'), 'utf8'))
      expect(creds.refs[PROXY_CREDENTIAL_REF]).toBe(first.proxyKey)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})
