import {homedir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdtemp, mkdir, rm, writeFile, readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {describe, expect, it} from 'vitest'

import {parse, stringify} from 'yaml'
import dotenv from 'dotenv'

import {resolveAgentPath, setPath} from '#agent/place-credentials.js'

const execFileP = promisify(execFile)
const placeScript = fileURLToPath(new URL('../../docker/agent/place-credentials.js', import.meta.url))

/*
 * The writer's whole job is to land a fake into a {version, refs} store and serialize it back as YAML. A fake
 * that "lands" in memory but vanishes on the stringify/parse round-trip is the exact silent-desync bug this
 * suite guards against (see docs/ideas/agent-config-credentials.md — the store must round-trip to `refs.<name>`
 * with the value intact).
 */
describe('placement survives the YAML round-trip', () => {
  it('keeps a plain refs.<name> fake through stringify + parse', () => {
    const store = {version: 1, refs: {}}
    setPath(store, 'refs.DEEPINFRA_API_KEY', 'fake-token')
    const reparsed = parse(stringify(store))
    expect(reparsed).toEqual({version: 1, refs: {DEEPINFRA_API_KEY: 'fake-token'}})
  })

  it('recovers a scalar refs into a plain object before writing (no list drop)', () => {
    const store = parse(stringify({version: 1, refs: 'stale'}))
    // main() normalizes a non-object refs back to {}; mirror that here.
    if (typeof store.refs !== 'object' || store.refs === null || Array.isArray(store.refs)) {
      store.refs = {}
    }
    setPath(store, 'refs.DEEPINFRA_API_KEY', 'fake-token')
    expect(parse(stringify(store))).toEqual({version: 1, refs: {DEEPINFRA_API_KEY: 'fake-token'}})
  })
})

describe('resolveAgentPath', () => {
  it('expands a leading ~ to the process home', () => {
    expect(resolveAgentPath('~')).toBe(homedir())
    expect(resolveAgentPath('~/.dsh/.credentials.yaml')).toBe(join(homedir(), '.dsh/.credentials.yaml'))
  })

  it('keeps absolute paths and resolves relative against cwd', () => {
    expect(resolveAgentPath('/abs/path')).toBe('/abs/path')
    expect(resolveAgentPath('rel/path')).toBe(resolve(process.cwd(), 'rel/path'))
  })

  it('returns null for non-string/empty input', () => {
    expect(resolveAgentPath(undefined)).toBeNull()
    expect(resolveAgentPath('')).toBeNull()
    expect(resolveAgentPath(42)).toBeNull()
  })
})

describe('placement lookups the fake by service name (secrets.<name>)', () => {
  it('writes each fake into agent.name using the service key as the fakes-doc lookup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-place-'))
    try {
      const storePath = join(dir, '.dsh', '.credentials.yaml')
      // Fakes doc is keyed by the SERVICE name (deepinfra / slack), matching the guard's swap table.
      const fakes = {
        deepinfra: 'fake-deepinfra',
        slack: 'fake-slack'
      }
      const manifest = {
        secrets: {
          deepinfra: {agent: {type: 'yaml', path: storePath, name: 'refs.DEEPINFRA_API_KEY'}},
          slack: {agent: {type: 'yaml', path: join(dir, '.env.yaml'), name: 'SLACK_API_KEY'}}
        }
      }
      const fakesPath = join(dir, 'fakes')
      const manifestPath = join(dir, 'agent.config.yaml')
      await writeFile(fakesPath, JSON.stringify(fakes) + '\n')
      await writeFile(manifestPath, JSON.stringify(manifest) + '\n')

      await execFileP(process.execPath, [placeScript], {
        env: {SLOPBOX_AGENT_CONFIG: manifestPath, SLOPBOX_FAKES: fakesPath}
      })

      // Each fake landed in its agent.name slot, looked up by service name (not the agent.name tail).
      const creds = parse(await readFile(storePath, 'utf8'))
      expect(creds.refs.DEEPINFRA_API_KEY).toBe('fake-deepinfra')
      const env = parse(await readFile(join(dir, '.env.yaml'), 'utf8'))
      expect(env.SLACK_API_KEY).toBe('fake-slack')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('places fakes into a .json target file (dotted name)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-place-json-'))
    try {
      const jsonPath = join(dir, '.dsh', '.credentials.json')
      const fakes = {deepinfra: 'fake-deepinfra-json'}
      const manifest = {
        secrets: {deepinfra: {agent: {type: 'json', path: jsonPath, name: 'refs.DEEPINFRA_API_KEY'}}}
      }
      const fakesPath = join(dir, 'fakes')
      const manifestPath = join(dir, 'agent.config.yaml')
      await writeFile(fakesPath, JSON.stringify(fakes) + '\n')
      await writeFile(manifestPath, JSON.stringify(manifest) + '\n')
      // Pre-seed an unrelated JSON field that must survive.
      await mkdir(join(dir, '.dsh'), {recursive: true})
      await writeFile(jsonPath, JSON.stringify({version: 1, refs: {UNRELATED: 'keep'}}) + '\n')

      await execFileP(process.execPath, [placeScript], {
        env: {SLOPBOX_AGENT_CONFIG: manifestPath, SLOPBOX_FAKES: fakesPath}
      })

      const json = JSON.parse(await readFile(jsonPath, 'utf8'))
      expect(json.refs.DEEPINFRA_API_KEY).toBe('fake-deepinfra-json')
      expect(json.refs.UNRELATED).toBe('keep')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('places fakes into a .env target file, keeping unrelated keys (parsed via dotenv)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-place-env-'))
    try {
      const envPath = join(dir, '.env')
      const fakes = {deepinfra: 'fake-deepinfra-env', slack: 'fake-slack-env'}
      const manifest = {
        secrets: {
          deepinfra: {agent: {type: 'env', path: envPath, name: 'DEEPINFRA_API_KEY'}},
          slack: {agent: {type: 'env', path: envPath, name: 'SLACK_API_KEY'}}
        }
      }
      const fakesPath = join(dir, 'fakes')
      const manifestPath = join(dir, 'agent.config.yaml')
      await writeFile(fakesPath, JSON.stringify(fakes) + '\n')
      await writeFile(manifestPath, JSON.stringify(manifest) + '\n')
      await writeFile(envPath, '# keep me\nDEEPINFRA_API_KEY=old-value\nUNRELATED=keep-unrelated\n')

      await execFileP(process.execPath, [placeScript], {
        env: {SLOPBOX_AGENT_CONFIG: manifestPath, SLOPBOX_FAKES: fakesPath}
      })

      // Wholesale rewrite (like yaml/json): parsed keys survive, comments do not.
      const parsed = dotenv.parse(await readFile(envPath, 'utf8'))
      expect(parsed.DEEPINFRA_API_KEY).toBe('fake-deepinfra-env')
      expect(parsed.SLACK_API_KEY).toBe('fake-slack-env')
      expect(parsed.UNRELATED).toBe('keep-unrelated')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('retrieves from yaml while placing the fake into a .env file (host/agent independence)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-place-mixed-'))
    try {
      // The manifest is agent-side only; the host half is just carried through, so assert the agent half targets .env while the host half names yaml — both coexist.
      const envPath = join(dir, '.dsh', '.env')
      const fakes = {deepinfra: 'fake-deepinfra-mixed'}
      const manifest = {
        secrets: {
          deepinfra: {
            host: {type: 'yaml', path: '~/.dsh/.credentials.yaml', name: 'refs.DEEPINFRA_API_KEY'},
            agent: {type: 'env', path: envPath, name: 'DEEPINFRA_API_KEY'}
          }
        }
      }
      const fakesPath = join(dir, 'fakes')
      const manifestPath = join(dir, 'agent.config.yaml')
      await writeFile(fakesPath, JSON.stringify(fakes) + '\n')
      await writeFile(manifestPath, JSON.stringify(manifest) + '\n')

      await execFileP(process.execPath, [placeScript], {
        env: {SLOPBOX_AGENT_CONFIG: manifestPath, SLOPBOX_FAKES: fakesPath}
      })

      const text = await readFile(envPath, 'utf8')
      expect(text).toContain('DEEPINFRA_API_KEY=fake-deepinfra-mixed')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
