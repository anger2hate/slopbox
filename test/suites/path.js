import {describe, expect, it} from 'vitest'

import {setPath} from '#agent/services/place-credentials.js'
import {getPath} from '#runner/util/credentials.js'

// get/set agree on dotted paths: setter throws (no silent drop); reader tolerates missing paths.
describe('getPath/setPath parity', () => {
  it('round-trips a plain dotted name (refs.DEEPINFRA_API_KEY)', () => {
    const store = {}
    setPath(store, 'refs.DEEPINFRA_API_KEY', 'fake')
    expect(getPath(store, 'refs.DEEPINFRA_API_KEY')).toBe('fake')
  })

  it('get/set agree on intermediate-object creation', () => {
    const store = {}
    setPath(store, 'a.b.c.d', 'leaf')
    expect(store).toEqual({a: {b: {c: {d: 'leaf'}}}})
    expect(getPath(store, 'a.b.c.d')).toBe('leaf')
    expect(getPath(store, 'a.b.c')).toEqual({d: 'leaf'})
    expect(getPath(store, 'a.b.missing')).toBeUndefined()
  })

  it('overwrites a scalar intermediate as a fresh object (no silent drop)', () => {
    const store = {refs: 'was-a-string'}
    setPath(store, 'refs.DEEPINFRA_API_KEY', 'fake')
    expect(getPath(store, 'refs.DEEPINFRA_API_KEY')).toBe('fake')
    expect(store.refs).toEqual({DEEPINFRA_API_KEY: 'fake'})
  })

  it('getPath returns undefined for a missing first step without throwing', () => {
    expect(getPath({}, 'nope.deep')).toBeUndefined()
    expect(getPath(undefined, 'a.b')).toBeUndefined()
    expect(getPath(null, 'a.b')).toBeUndefined()
    expect(getPath({a: 1}, 'a.b.c')).toBeUndefined()
  })
})

describe('setPath fail-loud guarding', () => {
  it('throws on an array target (dot-prop would write a key YAML drops)', () => {
    expect(() => setPath(['x'], 'refs.DEEPINFRA_API_KEY', 'fake')).toThrow(TypeError)
  })

  it('throws on a non-object target (dot-prop no-ops on primitives)', () => {
    expect(() => setPath('str', 'a.b', 'v')).toThrow(TypeError)
    expect(() => setPath(null, 'a.b', 'v')).toThrow(TypeError)
  })

  it('throws on a numeric segment (would materialize an array)', () => {
    expect(() => setPath({}, 'refs.0.x', 'v')).toThrow(TypeError)
  })

  it('throws on an empty/blank name', () => {
    expect(() => setPath({}, '', 'v')).toThrow(TypeError)
  })

  it('does not pollute prototypes via __proto__', () => {
    const store = {}
    setPath(store, '__proto__.polluted', 'yes')
    expect({}.polluted).toBeUndefined()
    expect(store.polluted).toBeUndefined()
  })
})
