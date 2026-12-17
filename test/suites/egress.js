import {describe, expect, it} from 'vitest'

import {resolveEgress} from '#runner/resolvers/network.js'

describe('resolveEgress', () => {
  it('defaults to "off" when config has no network.egress', () => {
    expect(resolveEgress({})).toBe('off')
    expect(resolveEgress(null)).toBe('off')
    expect(resolveEgress({network: {}})).toBe('off')
  })

  it('returns "on" only for an explicit on', () => {
    expect(resolveEgress({network: {egress: 'on'}})).toBe('on')
  })

  it('normalizes any non-"on" value to "off"', () => {
    expect(resolveEgress({network: {egress: 'off'}})).toBe('off')
    expect(resolveEgress({network: {egress: 'bogus'}})).toBe('off')
  })
})
