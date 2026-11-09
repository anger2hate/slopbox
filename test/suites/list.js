import {beforeEach, describe, expect, it, vi} from 'vitest'

import {composeLs} from '#runner/wrappers/docker.js'
import {projectDiskAndMemory} from '#runner/lib/usage.js'
import {isBoxProject} from '#runner/lib/box.js'
import {formatBytes, formatMemoryGB, parseMemUsageBytes} from '#runner/util/format.js'
import {list as listAction} from '#runner/actions/list.js'
import {list as resolveList} from '#runner/resolvers/list.js'
import {setOutput} from '#runner/util/logger.js'

// Compose the resolver with its bare action, exactly as the CLI barrel does.
const list = resolveList(listAction)

// Stub the compose seam at the docker wrapper and usage modules, so the runtime stays clean.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    composeLs: vi.fn(async () => [])
  }
})

vi.mock('#runner/lib/usage.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    projectDiskAndMemory: vi.fn(async () => ({diskBytes: 0, memoryBytes: 0}))
  }
})

describe('formatBytes', () => {
  it('returns 0B for zero, negative, or non-finite input', () => {
    expect(formatBytes(0)).toBe('0B')
    expect(formatBytes(-5)).toBe('0B')
    expect(formatBytes(NaN)).toBe('0B')
    expect(formatBytes(Infinity)).toBe('0B')
  })

  it('formats bytes through the binary units', () => {
    expect(formatBytes(1)).toBe('1B')
    expect(formatBytes(1023)).toBe('1023B')
    expect(formatBytes(1024)).toBe('1KiB')
    expect(formatBytes(1536)).toBe('1.5KiB')
    expect(formatBytes(1048576)).toBe('1MiB')
    expect(formatBytes(1073741824)).toBe('1GiB')
  })
})

describe('formatMemoryGB', () => {
  it('formats bytes as decimal gigabytes', () => {
    expect(formatMemoryGB(0)).toBe('0.00')
    expect(formatMemoryGB(128000000)).toBe('0.13')
    expect(formatMemoryGB(1000000000)).toBe('1.00')
  })

  it('returns 0.00 for negative or non-finite input', () => {
    expect(formatMemoryGB(-1)).toBe('0.00')
    expect(formatMemoryGB(NaN)).toBe('0.00')
  })
})

describe('parseMemUsageBytes', () => {
  it('parses the used side of a docker stats MemUsage value', () => {
    expect(parseMemUsageBytes('58.32MiB / 7.602GiB')).toBeCloseTo(58.32 * 1024 ** 2, 0)
    expect(parseMemUsageBytes('123MB / 1.5GB')).toBeCloseTo(123 * 1000 ** 2, 0)
    expect(parseMemUsageBytes('4KiB / 1MiB')).toBe(4096)
    expect(parseMemUsageBytes('1B / 2B')).toBe(1)
  })

  it('returns 0 for unparseable or non-string input', () => {
    expect(parseMemUsageBytes('')).toBe(0)
    expect(parseMemUsageBytes('no numbers here')).toBe(0)
    expect(parseMemUsageBytes(null)).toBe(0)
    expect(parseMemUsageBytes(undefined)).toBe(0)
    expect(parseMemUsageBytes(12345)).toBe(0)
  })
})

describe('isBoxProject', () => {
  it('matches the slopbox project name structure', () => {
    expect(isBoxProject('slopbox_my-box-1234abcd')).toBe(true)
    expect(isBoxProject('slopbox_box-a1b2c3d4')).toBe(true)
    expect(isBoxProject('slopbox_x-00000000')).toBe(true)
  })

  it('rejects unrelated compose project names', () => {
    expect(isBoxProject('myapp-1')).toBe(false)
    expect(isBoxProject('slopbox_other')).toBe(false)
    expect(isBoxProject('slopbox_my-box-1234abc')).toBe(false) // 7 hex chars, not 8
    expect(isBoxProject('slopbox_my-box-1234abcde')).toBe(false) // 9 hex chars
    expect(isBoxProject('SLOPBOX_my-box-1234abcd')).toBe(false) // case-sensitive
    expect(isBoxProject('')).toBe(false)
  })
})

let lines

describe('list (quiet)', () => {
  beforeEach(() => {
    lines = []
    setOutput((...args) => lines.push(...args))
    composeLs.mockClear()
    projectDiskAndMemory.mockClear()
  })

  it('prints one matching box name per line, ignoring foreign projects', async () => {
    composeLs.mockResolvedValue([
      {Name: 'slopbox_alpha-11111111', Status: 'running(1)'},
      {Name: 'foreign-project', Status: 'running(1)'},
      {Name: 'slopbox_beta-22222222', Status: 'exited(1)'}
    ])

    await list({quiet: true})

    expect(lines).toEqual([
      'slopbox_alpha-11111111',
      'slopbox_beta-22222222'
    ])
  })
})

describe('list (table)', () => {
  beforeEach(() => {
    lines = []
    setOutput((...args) => lines.push(...args))
    composeLs.mockClear()
    projectDiskAndMemory.mockClear()
  })

  it('renders NAME / STATUS / DISK / MEMORY (GB) for each box', async () => {
    composeLs.mockResolvedValue([
      {Name: 'slopbox_one-11111111', Status: 'running(1)'},
      {Name: 'slopbox_two-22222222', Status: 'exited(1)'}
    ])
    projectDiskAndMemory.mockImplementation(async (name) => name.includes('one')
      ? {diskBytes: 1048576, memoryBytes: 128000000}
      : {diskBytes: 0, memoryBytes: 0})

    await list({})

    // The NAME column is padded to the widest name, so assert on column labels rather than exact spacing.
    expect(lines[0]).toMatch(/^NAME\s+STATUS\s+DISK\s+MEMORY \(GB\)$/)
    expect(lines[1]).toContain('slopbox_one-11111111')
    expect(lines[1]).toContain('running(1)')
    expect(lines[1]).toContain('1MiB')
    expect(lines[1]).toContain('0.13')
    expect(lines[2]).toContain('slopbox_two-22222222')
    expect(lines[2]).toContain('exited(1)')
    expect(lines[2]).toContain('0B')
    expect(lines[2]).toContain('0.00')
  })

  it('prints only the header when no boxes match', async () => {
    composeLs.mockResolvedValue([])

    await list({})

    expect(lines).toEqual(['NAME   STATUS   DISK   MEMORY (GB)'])
  })
})
