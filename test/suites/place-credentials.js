import {homedir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {describe, expect, it} from 'vitest'

import {parse, stringify} from 'yaml'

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
      const manifestPath = join(dir, 'agent.config.yml')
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
})
