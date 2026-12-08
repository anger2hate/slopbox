import {execFile} from 'node:child_process'
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {shell} from '#runner/actions/shell.js'
import {logs} from '#runner/actions/logs.js'
import {storeDir, storeDirName} from '#runner/resolvers/host.js'
import {setEnabled} from '#runner/util/renderer.js'

// Stub docker runtime/seam fns so resolution + delegation are read-only (no live daemon).
const {isRunning, hostPort, exec, logsPassthrough} = vi.hoisted(() => ({
  isRunning: vi.fn(async () => false),
  hostPort: vi.fn(async () => null),
  exec: vi.fn(async () => ({code: 0, signal: null})),
  logsPassthrough: vi.fn(async () => ({code: 0, signal: null}))
}))

vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning,
    hostPort,
    exec,
    logsPassthrough
  }
})

let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-shell-logs-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
  isRunning.mockReset().mockResolvedValue(false)
  hostPort.mockReset().mockResolvedValue(null)
  exec.mockReset().mockResolvedValue({code: 0, signal: null})
  logsPassthrough.mockReset().mockResolvedValue({code: 0, signal: null})
})
afterEach(async () => {
  process.exitCode = undefined
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-shell-logs-'))
}

// Shell/logs resolve a stopped or running box by its store; a wholly fresh path is not a box.
async function linkBoxStore(dir) {
  const target = storeDir(dir)
  await mkdir(target, {recursive: true})
  await symlink(target, join(dir, '.slopbox'), 'dir')
}

describe('shell action', () => {
  it('rejects a non-box even when its stale compose project is running', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await expect(shell(undefined, {path: dir})).rejects.toThrow('not a box here')
      expect(exec).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('fails with an actionable message when a resolvable box is not running', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    try {
      await expect(shell(undefined, {path: dir})).rejects.toThrow('the box isn\'t running — run `slopbox up`')
      expect(exec).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('resolves a stopped box from its canonical store without a project symlink', async () => {
    const dir = await tempDir()
    await mkdir(storeDir(dir), {recursive: true})
    try {
      await expect(shell(undefined, {path: dir})).rejects.toThrow('the box isn\'t running — run `slopbox up`')
      expect(exec).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it.each(['wat', 'constructor', '__proto__', 'toString'])('rejects unknown service %s before delegating', async (service) => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await expect(shell(service, {path: dir}))
        .rejects.toThrow(`unknown service "${service}" (expected "agent" or "guard")`)
      expect(exec).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('delegates to compose exec bash for the default agent service', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    isRunning.mockResolvedValue(true)
    try {
      await shell(undefined, {path: dir})
      expect(exec).toHaveBeenCalledTimes(1)
      const call = exec.mock.calls[0][0]
      expect(call.service).toBe('agent')
      expect(call.project).toBeTruthy()
      expect(call.files).toEqual([expect.stringContaining('compose.yaml')])
      expect(call.envPairs).toEqual([
        'SLOPBOX_PROMPT_SERVICE=agent',
        `SLOPBOX_PROMPT_PROJECT=${basename(dir)}`
      ])
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('maps the guard positional to the guard service', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    isRunning.mockResolvedValue(true)
    try {
      await shell('guard', {path: dir})
      expect(exec.mock.calls[0][0].service).toBe('guard')
      expect(exec.mock.calls[0][0].envPairs).toEqual([
        'SLOPBOX_PROMPT_SERVICE=guard',
        `SLOPBOX_PROMPT_PROJECT=${basename(dir)}`
      ])
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('maps a delegated SIGTERM termination to exit status 143', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    isRunning.mockResolvedValue(true)
    exec.mockResolvedValue({code: null, signal: 'SIGTERM'})
    try {
      await shell(undefined, {path: dir})
      expect(process.exitCode).toBe(143)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('logs action', () => {
  it('rejects a non-box even when its stale compose project is running', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await expect(logs(undefined, {path: dir})).rejects.toThrow('not a box here')
      expect(logsPassthrough).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('fails with an actionable message when a resolvable box is not running', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    try {
      await expect(logs(undefined, {path: dir})).rejects.toThrow('the box isn\'t running — run `slopbox up`')
      expect(logsPassthrough).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('resolves a stopped box from its canonical store without a project symlink', async () => {
    const dir = await tempDir()
    await mkdir(storeDir(dir), {recursive: true})
    try {
      await expect(logs(undefined, {path: dir})).rejects.toThrow('the box isn\'t running — run `slopbox up`')
      expect(logsPassthrough).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it.each(['db', 'constructor', '__proto__', 'toString'])('rejects unknown service %s before delegating', async (service) => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await expect(logs(service, {path: dir}))
        .rejects.toThrow(`unknown service "${service}" (expected "agent" or "guard")`)
      expect(logsPassthrough).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('delegates one-shot logs (no follow) for the default agent service', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    isRunning.mockResolvedValue(true)
    try {
      await logs(undefined, {path: dir})
      expect(logsPassthrough).toHaveBeenCalledTimes(1)
      const call = logsPassthrough.mock.calls[0][0]
      expect(call.service).toBe('agent')
      expect(call.follow).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('delegates follow logs for the guard service when -f is set', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    isRunning.mockResolvedValue(true)
    try {
      await logs('guard', {path: dir, follow: true})
      const call = logsPassthrough.mock.calls[0][0]
      expect(call.service).toBe('guard')
      expect(call.follow).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('maps a delegated SIGTERM termination to exit status 143', async () => {
    const dir = await tempDir()
    await linkBoxStore(dir)
    isRunning.mockResolvedValue(true)
    logsPassthrough.mockResolvedValue({code: null, signal: 'SIGTERM'})
    try {
      await logs(undefined, {path: dir})
      expect(process.exitCode).toBe(143)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

const CLI = fileURLToPath(new URL('../../bin/slopbox.js', import.meta.url))

function runCli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], {cwd: process.cwd(), env}, (error, stdout, stderr) => {
      resolve({code: error ? error.code ?? 1 : 0, stdout, stderr})
    })
  })
}

// A real CLI + executable Docker seam, without requiring a daemon or modifying a live stack.
async function cliDockerFixture({linked = true} = {}) {
  const root = await tempDir()
  const box = join(root, 'box')
  const storeRoot = join(root, 'store')
  const calls = join(root, 'docker-calls.jsonl')
  await mkdir(box)
  await mkdir(storeRoot)
  await writeFile(calls, '')

  if (linked) {
    const storePath = join(storeRoot, 'projects', storeDirName(box))
    await mkdir(storePath, {recursive: true})
    await symlink(storePath, join(box, '.slopbox'), 'dir')
  }

  const docker = join(root, 'docker')
  await writeFile(docker, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_DOCKER_CALLS, JSON.stringify(args) + '\\n')
if (args.includes('ps')) {
  console.log('fake-running-container')
  process.exit(0)
}
if (args.includes('port')) {
  console.log('127.0.0.1:45678')
  process.exit(0)
}
if (process.env.FAKE_DOCKER_SIGNAL) process.kill(process.pid, process.env.FAKE_DOCKER_SIGNAL)
if (args.includes('logs')) console.log('application-log')
`, {mode: 0o755})

  return {
    root,
    box,
    calls,
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      SLOPBOX_STORE: storeRoot,
      FAKE_DOCKER_CALLS: calls,
      NO_COLOR: '1'
    }
  }
}

async function delegatedDockerCalls(fixture) {
  const text = await readFile(fixture.calls, 'utf8')
  return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

describe('shell/logs real CLI passthrough', () => {
  it('rejects a stale running project when the path has no box store or symlink', async () => {
    const fixture = await cliDockerFixture({linked: false})
    try {
      const result = await runCli(['shell', '--path', fixture.box], fixture.env)
      expect(result).toEqual({code: 1, stdout: '', stderr: 'slopbox: not a box here\n'})
      expect(await delegatedDockerCalls(fixture)).toHaveLength(2) // ps + port only; never exec
    } finally {
      await rm(fixture.root, {recursive: true, force: true})
    }
  })

  it.each([
    {args: ['logs', 'guard'], expected: ['logs', 'guard']},
    {args: ['logs', 'guard', '--follow'], expected: ['logs', '--follow', 'guard']}
  ])('delegates $args without rewriting or stripping log bytes', async ({args, expected}) => {
    const fixture = await cliDockerFixture()
    try {
      const result = await runCli([...args, '--path', fixture.box], fixture.env)
      expect(result).toEqual({code: 0, stdout: 'application-log\n', stderr: ''})
      const calls = await delegatedDockerCalls(fixture)
      const delegated = calls.find((call) => call.includes('logs'))
      expect(delegated.slice(-expected.length)).toEqual(expected)
      expect(delegated).not.toContain('--no-color')
    } finally {
      await rm(fixture.root, {recursive: true, force: true})
    }
  })

  it('exits 143 when the delegated Docker process receives SIGTERM', async () => {
    const fixture = await cliDockerFixture()
    fixture.env.FAKE_DOCKER_SIGNAL = 'SIGTERM'
    try {
      const result = await runCli(['logs', '--path', fixture.box], fixture.env)
      expect(result).toEqual({code: 143, stdout: '', stderr: ''})
    } finally {
      await rm(fixture.root, {recursive: true, force: true})
    }
  })
})
