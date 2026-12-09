import {execFile} from 'node:child_process'
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {up} from '#runner/actions/up.js'
import * as repo from '#runner/lib/repo.js'
import {setEnabled} from '#runner/util/renderer.js'
import {storeDir} from '#runner/resolvers/host.js'

/* Focused integration test for `up`'s `agent`-remote side effect (spec §3): wired by default,
   skipped when `workdir.git_remote: false`. The heavy seams (docker, dsh, credentials, secrets,
   ca, compose) are stubbed so `up` runs through resolution + provisioning to the wiring step. */

vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    networkExists: vi.fn(async () => true),
    hostPort: vi.fn(async () => null),
    up: vi.fn(async () => undefined),
    followLogs: vi.fn(async () => ({code: 0, signal: null}))
  }
})
vi.mock('#runner/agent/dsh.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    seedDshHome: vi.fn(async () => undefined),
    waitForToken: vi.fn(async () => 'token')
  }
})
vi.mock('#runner/agent/credentials.js', () => ({
  seedAgentConfig: vi.fn(async () => undefined)
}))
vi.mock('#runner/lib/secrets.js', () => ({
  sealBoxSecrets: vi.fn(async () => ({})),
  reapSecretsKey: vi.fn(async () => false)
}))
vi.mock('#runner/lib/ca.js', () => ({
  ensureBoxCa: vi.fn(async () => undefined)
}))
vi.mock('#runner/lib/compose.js', () => ({
  writeVolumesOverride: vi.fn(async () => undefined),
  upOptions: vi.fn(() => ({files: [], project: 'p'}))
}))
vi.mock('#runner/lib/repo.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ensureAgentRemote: vi.fn(async () => 'added')
  }
})

let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-up-git-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-up-git-'))
}

function gitbin(args, cwd) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
    execFile('git', args, {cwd, env}, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args.join(' ')}: ${stderr}`.trim()))
      else resolve(String(stdout).trim())
    })
  })
}

// A minimal repo box: a committed repo so `up`'s workdir clone succeeds.
async function repoBox(dir) {
  await gitbin(['init'], dir)
  await writeFile(join(dir, 'hello.txt'), 'hi\n')
  await gitbin(['add', 'hello.txt'], dir)
  await gitbin(['commit', '-m', 'init'], dir)
}

describe('up wires the agent remote', () => {
  beforeEach(() => {
    repo.ensureAgentRemote.mockClear()
  })

  it('wires the agent remote by default for a repo box', async () => {
    const dir = await tempDir()
    try {
      await repoBox(dir)
      await up({path: dir})
      expect(repo.ensureAgentRemote).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('skips wiring when workdir.git_remote is false', async () => {
    const dir = await tempDir()
    try {
      await repoBox(dir)
      await mkdir(join(storeDir(dir), 'config'), {recursive: true})
      await symlink(storeDir(dir), join(dir, '.slopbox'), 'dir')
      await writeFile(join(storeDir(dir), 'config', 'local.yaml'), 'workdir:\n  git_remote: false\n')

      await up({path: dir})
      expect(repo.ensureAgentRemote).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
