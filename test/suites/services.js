import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'
import {stringify} from 'yaml'

import {resolveApiProxy} from '#runner/resolvers/guard.js'

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-services-'))
}

async function writeConfig(box, services) {
  await mkdir(join(box, '.slopbox'), {recursive: true})
  await writeFile(join(box, '.slopbox', 'config.yml'), stringify({guard: {api_proxy: services}}))
}

// Writes the exact example deepinfra service and its credential file into a temp box.
async function writeExample(box) {
  await writeConfig(box, {
    deepinfra: {
      endpoint: 'https://api.deepinfra.com',
      auth: 'header',
      credentials: {type: 'yaml', path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
      proxy_secret: 'this-is-fake'
    }
  })
  await writeFile(join(box, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')
}

describe('resolveApiProxy', () => {
  it('resolves the example deepinfra service to a normalized allowlist entry', async () => {
    const box = await tempDir()
    try {
      await writeExample(box)

      const services = await resolveApiProxy(box)

      expect(services).toHaveLength(1)
      expect(services[0]).toEqual({
        name: 'deepinfra',
        endpoint: 'https://api.deepinfra.com',
        hostname: 'api.deepinfra.com',
        auth: 'header',
        apiKeyEnv: 'DEEPINFRA_API_KEY',
        proxySecret: 'this-is-fake',
        key: 'real-deepinfra-key'
      })
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('returns [] when config.yml has no api_proxy table', async () => {
    const box = await tempDir()
    try {
      await mkdir(join(box, '.slopbox'), {recursive: true})
      await writeFile(join(box, '.slopbox', 'config.yml'), 'mode: dir\n')
      expect(await resolveApiProxy(box)).toEqual([])
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('skips a service with no parseable endpoint host', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        broken: {
          endpoint: 'not-a-url',
          credentials: {path: join(box, '.credentials'), name: 'refs.X'}
        }
      })
      expect(await resolveApiProxy(box)).toEqual([])
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('leaves key null when the credential file is missing', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        deepinfra: {
          endpoint: 'https://api.deepinfra.com',
          credentials: {path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
          proxy_secret: 'this-is-fake'
        }
      })
      const [service] = await resolveApiProxy(box)
      expect(service.key).toBeNull()
      expect(service.hostname).toBe('api.deepinfra.com')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })
})
