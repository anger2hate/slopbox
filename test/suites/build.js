import {describe, expect, it} from 'vitest'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parse} from 'yaml'

import {swapCredentialsForProxy, swapBaseUrlsForProxy} from '#runner/lib/build.js'

const CREDENTIALS = `
version: 1
records:
  client-connection/browser-session:
    kind: grant
    payload:
      version: 1
      secret: aR7WAT79hve_uQk5rwFvCVIeLLog-yZoIaxyiVMIZ64
refs:
  MODAL_DEEPSEEK_API_KEY: wk-wCUIniLwdGAnency6Jdllt.ws-SAeOQyXZEDv96h6468D9L7
  DEEPINFRA_API_KEY: sk-di-zdyn7f9jExFzRrtHtqiVzKqgM46651k4
  AMAZON_BEDROCK_API_KEY: asdfasdf
`

const BASE_URLS = `
version: 1
baseUrl: https://api.example.com
refs:
  deepseek:
    baseUrl: https://api.deepseek.com
  openai:
    baseUrl: https://api.openai.com
nested:
  providers:
    baseUrl: https://api.anthropic.com
`

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-'))
}

describe('swapCredentialsForProxy', () => {
  it('replaces refs with a single proxy_token and returns a token', async () => {
    const dir = await tempDir()
    const input = join(dir, 'in.yml')
    const output = join(dir, 'out.yml')

    try {
      await writeFile(input, CREDENTIALS)

      const token = await swapCredentialsForProxy(input, output)

      expect(token).toMatch(/^[A-Za-z0-9_-]+$/)

      const parsed = parse(await readFile(output, 'utf8'))

      expect(Object.keys(parsed.refs)).toEqual(['proxy_token'])
      expect(parsed.refs.proxy_token).toBe(token)

      // The rest of the document is preserved.
      expect(parsed.version).toBe(1)
      expect(parsed.records['client-connection/browser-session'].kind).toBe('grant')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('returns a fresh token each call', async () => {
    const dir = await tempDir()
    const input = join(dir, 'in.yml')

    try {
      await writeFile(input, CREDENTIALS)

      const a = await swapCredentialsForProxy(input, join(dir, 'a.yml'))
      const b = await swapCredentialsForProxy(input, join(dir, 'b.yml'))

      expect(a).not.toBe(b)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('swapBaseUrlsForProxy', () => {
  it('rewrites every baseUrl to http://localhost:8080', async () => {
    const dir = await tempDir()
    const input = join(dir, 'in.yml')
    const output = join(dir, 'out.yml')

    try {
      await writeFile(input, BASE_URLS)

      await swapBaseUrlsForProxy(input, output)

      const parsed = parse(await readFile(output, 'utf8'))

      expect(parsed.baseUrl).toBe('http://localhost:8080')
      expect(parsed.refs.deepseek.baseUrl).toBe('http://localhost:8080')
      expect(parsed.refs.openai.baseUrl).toBe('http://localhost:8080')
      expect(parsed.nested.providers.baseUrl).toBe('http://localhost:8080')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('leaves non-baseUrl fields untouched', async () => {
    const dir = await tempDir()
    const input = join(dir, 'in.yml')
    const output = join(dir, 'out.yml')

    try {
      await writeFile(input, 'version: 1\nname: kept\nbaseUrl: https://old.example.com\n')

      await swapBaseUrlsForProxy(input, output)

      const parsed = parse(await readFile(output, 'utf8'))

      expect(parsed.version).toBe(1)
      expect(parsed.name).toBe('kept')
      expect(parsed.baseUrl).toBe('http://localhost:8080')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
