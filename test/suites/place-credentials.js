import {homedir} from 'node:os'
import {join, resolve} from 'node:path'
import {describe, expect, it} from 'vitest'

import {parse, stringify} from 'yaml'

import {resolveAgentPath, setPath} from '#agent/place-credentials.js'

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
