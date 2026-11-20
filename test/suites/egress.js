import {describe, expect, it} from 'vitest'

import {resolveEgress} from '#runner/resolvers/network.js'

describe('resolveEgress', () => {
  it('defaults to "on" when config has no network.egress', () => {
    expect(resolveEgress({})).toBe('on')
    expect(resolveEgress(null)).toBe('on')
    expect(resolveEgress({network: {}})).toBe('on')
  })

  it('returns "off" only for an explicit off', () => {
    expect(resolveEgress({network: {egress: 'off'}})).toBe('off')
  })

  it('normalizes any non-"off" value to "on"', () => {
    expect(resolveEgress({network: {egress: 'on'}})).toBe('on')
    expect(resolveEgress({network: {egress: 'bogus'}})).toBe('on')
  })
})
