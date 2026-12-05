import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

/* Process-level output contract (spec §5.4): spawn the real CLI and assert the stdout/stderr
   split, error prefixes, silent mode, and color overrides — things unit-testing the renderer
   sinks alone cannot prove. */
const CLI = fileURLToPath(new URL('../../bin/slopbox.js', import.meta.url))

function runCli(args, {env = {}} = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], {
      env: {...process.env, ...env},
      cwd: process.cwd()
    }, (err, stdout, stderr) => {
      resolve({code: err ? err.code ?? 1 : 0, stdout, stderr})
    })
  })
}

describe('cli process output contract', () => {
  it('prints version text to stdout and nothing to stderr', async () => {
    const {code, stdout, stderr} = await runCli(['--version'])
    expect(code).toBe(0)
    expect(stdout.trim()).toBe('0.1.0')
    expect(stderr).toBe('')
  })

  it('prints help to stdout with a non-TTY stream unstyled', async () => {
    const {code, stdout, stderr} = await runCli(['--help'])
    expect(code).toBe(0)
    expect(stdout).toContain('Usage: slopbox')
    expect(stdout).not.toContain('\u001b[')
    expect(stderr).toBe('')
  })

  it('fails on a missing directory with the slopbox: prefix on stderr and empty stdout', async () => {
    const {code, stdout, stderr} = await runCli(['status', '--path', '/definitely/not/here'])
    expect(code).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/^slopbox: no directory at /)
  })

  it('rejects conflicting --silent and --verbose flags as a usage error', async () => {
    const {code, stdout, stderr} = await runCli(['--silent', '--verbose', 'status'])
    expect(code).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toContain('slopbox: --silent and --verbose are mutually exclusive')
  })

  it('honors NO_COLOR precedence even when FORCE_COLOR is set', async () => {
    const {code, stdout, stderr} = await runCli(['--help'], {
      env: {NO_COLOR: '1', FORCE_COLOR: '1'}
    })
    expect(code).toBe(0)
    expect(stdout).not.toContain('\u001b[')
    expect(stderr).toBe('')
  })
})
