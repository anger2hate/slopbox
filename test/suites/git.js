import {execFile} from 'node:child_process'
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {resolveBox} from '#runner/resolvers/box.js'
import {configPath, storeDir, workdirPath} from '#runner/resolvers/host.js'
import * as repo from '#runner/lib/repo.js'
import {runGitPassThrough, gitRemoteUrl} from '#runner/wrappers/git.js'
import {git} from '#runner/actions/git.js'
import {setEnabled} from '#runner/util/renderer.js'

// `resolveBox` queries docker for runtime facts; stub those seams so resolution is read-only.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-git-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-git-'))
}

async function gitbin(args, cwd) {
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

async function writeConfig(dir, body) {
  await mkdir(join(configPath(dir), '..'), {recursive: true})
  await writeFile(configPath(dir), body)
}

// Read an arbitrary git config value from a repo (gitRemoteUrl is remote-scoped, unlike this).
function gitConfig(repoPath, key) {
  return new Promise((resolve) => {
    execFile('git', ['config', '--get', key], {cwd: repoPath}, (err, stdout) => {
      if (err) return resolve(null)
      resolve(String(stdout).trim())
    })
  })
}

// Build a fully-provisioned repo box (committed host repo + store symlink + cloned workdir).
async function provisionRepo(dir) {
  await gitbin(['init'], dir)
  await writeFile(join(dir, 'hello.txt'), 'hi\n')
  await gitbin(['add', 'hello.txt'], dir)
  await gitbin(['commit', '-m', 'init'], dir)

  await mkdir(storeDir(dir), {recursive: true})
  await symlink(storeDir(dir), join(dir, '.slopbox'), 'dir')
  await gitbin(['clone', dir, workdirPath(dir)], dir)
}

describe('config.git_remote fact', () => {
  it('defaults to true (up wires the agent remote)', async () => {
    const dir = await tempDir()
    try {
      const box = await resolveBox({path: dir})
      expect(box.config.git_remote).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('resolves false from workdir.git_remote: false', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'workdir:\n  git_remote: false\n')
    try {
      const box = await resolveBox({path: dir})
      expect(box.config.git_remote).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('ensureAgentRemote', () => {
  it('adds the agent remote when absent (repo box)', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const box = await resolveBox({path: dir})

      expect(await repo.ensureAgentRemote(box)).toBe(repo.REMOTE_ADDED)
      expect(await gitRemoteUrl(dir, 'agent')).toBe('./.slopbox/workdir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('refreshes an existing ours-remote idempotently via set-url', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const box = await resolveBox({path: dir})
      await repo.ensureAgentRemote(box)

      // A second run is a no-clobber refresh (ours → set-url), not an error.
      expect(await repo.ensureAgentRemote(box)).toBe(repo.REMOTE_REFRESHED)
      expect(await gitRemoteUrl(dir, 'agent')).toBe('./.slopbox/workdir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('leaves a user-owned agent remote untouched', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      await gitbin(['remote', 'add', 'agent', '/some/other/repo'], dir)
      const box = await resolveBox({path: dir})

      expect(await repo.ensureAgentRemote(box)).toBe(repo.REMOTE_UNTOUCHED)
      expect(await gitRemoteUrl(dir, 'agent')).toBe('/some/other/repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('recognizes an ours-remote no matter the URL string form (realpath comparison)', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      // A differently-spelled but same-location URL is still "ours".
      await gitbin(['remote', 'add', 'agent', '.slopbox/workdir'], dir)
      const box = await resolveBox({path: dir})

      expect(await repo.ensureAgentRemote(box)).toBe(repo.REMOTE_REFRESHED)
      expect(await gitRemoteUrl(dir, 'agent')).toBe('./.slopbox/workdir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('is a no-op for a dir box', async () => {
    const dir = await tempDir()
    try {
      await writeConfig(dir, 'workdir:\n  mode: dir\n')
      // Materialize the workdir + symlink so the box reads as provisioned (dir mode).
      await mkdir(storeDir(dir), {recursive: true})
      await symlink(storeDir(dir), join(dir, '.slopbox'), 'dir')
      await mkdir(workdirPath(dir), {recursive: true})

      const box = await resolveBox({path: dir})
      expect(await repo.ensureAgentRemote(box)).toBe(repo.REMOTE_SKIP)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('runGitPassThrough', () => {
  it('runs git in the workdir and returns git\'s own exit code', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const workdir = workdirPath(dir)

      // A config write proves cwd was the workdir (writes into workdir/.git/config).
      const ok = await runGitPassThrough({cwd: workdir, args: ['config', '--local', 'slopbox.test', '1']})
      expect(ok.code).toBe(0)
      expect(await gitConfig(workdir, 'slopbox.test')).toBe('1')

      // A bad git subcommand surfaces git's own non-zero exit.
      const bad = await runGitPassThrough({cwd: workdir, args: ['definitely-not-a-git-command']})
      expect(bad.code).not.toBe(0)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('git action', () => {
  it('fails with an actionable message when the workdir is missing (never runs git in the host)', async () => {
    const dir = await tempDir()
    try {
      await gitbin(['init'], dir)
      await expect(git([], {path: dir})).rejects.toThrow('no workdir yet — run `slopbox up`')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('passes git args through to the workdir', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const workdir = workdirPath(dir)

      await git(['config', '--local', 'slopbox.pass', 'yes'], {path: dir})
      expect(await gitConfig(workdir, 'slopbox.pass')).toBe('yes')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('does not interpret the `remote` subcommand (pure passthrough)', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const workdir = workdirPath(dir)

      // `git remote add ...` must run the real git command in the workdir, not be intercepted.
      await git(['remote', 'add', 'upstream', workdir], {path: dir})
      expect(await gitRemoteUrl(workdir, 'upstream')).toBe(workdir)
      // The host repo's `agent` remote is untouched by a passthrough.
      expect(await gitRemoteUrl(dir, 'agent')).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('fetches origin before running the requested git command', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const workdir = workdirPath(dir)

      // Add a host-side commit; it only becomes visible in the workdir after a fetch.
      await writeFile(join(dir, 'second.txt'), 'second\n')
      await gitbin(['add', 'second.txt'], dir)
      await gitbin(['commit', '-m', 'second'], dir)

      await git(['status'], {path: dir})
      // The fetch refreshed origin/<branch> to the second commit (discover the branch, not assume main).
      const remoteBranch = await gitbin(['rev-parse', '--abbrev-ref', '@{u}'], workdir)
      const ref = await gitbin(['rev-parse', remoteBranch], workdir)
      const head = await gitbin(['rev-parse', 'HEAD'], dir)
      expect(ref).toBe(head)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('still runs the requested command when origin is unreachable (best-effort fetch)', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const workdir = workdirPath(dir)

      // Point origin at a URL that does not exist; fetch must fail silently, not block the command.
      await gitbin(['remote', 'set-url', 'origin', '/nonexistent/does-not-exist'], workdir)

      await git(['config', '--local', 'slopbox.pass', 'still-runs'], {path: dir})
      expect(await gitConfig(workdir, 'slopbox.pass')).toBe('still-runs')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('fetches agent back into the host repo (repo box)', async () => {
    const dir = await tempDir()
    try {
      await provisionRepo(dir)
      const workdir = workdirPath(dir)
      const box = await resolveBox({path: dir})
      await repo.ensureAgentRemote(box)

      // Commit inside the agent's workdir; `git` must fetch it back to the host's agent/* refs.
      await writeFile(join(workdir, 'agent.txt'), 'agent\n')
      await gitbin(['add', 'agent.txt'], workdir)
      await gitbin(['commit', '-m', 'agent work'], workdir)

      await git(['status'], {path: dir})

      // The agent fetch creates refs/remotes/agent/<branch>; derive the local branch name.
      const branch = await gitbin(['rev-parse', '--abbrev-ref', 'HEAD'], workdir)
      const agentRef = await gitbin(['rev-parse', `agent/${branch}`], dir)
      const workdirHead = await gitbin(['rev-parse', 'HEAD'], workdir)
      expect(agentRef).toBe(workdirHead)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('does not fetch agent for a dir box (no agent remote)', async () => {
    const dir = await tempDir()
    try {
      await writeConfig(dir, 'workdir:\n  mode: dir\n')
      await mkdir(storeDir(dir), {recursive: true})
      await symlink(storeDir(dir), join(dir, '.slopbox'), 'dir')
      await mkdir(workdirPath(dir), {recursive: true})

      // No origin in a dir-box workdir; the command must still run (origin fetch is best-effort).
      await git(['config', '--local', 'slopbox.pass', 'dir-runs'], {path: dir})
      // A dir box is not a git repo, so no agent remote fetch is attempted.
      expect(await gitRemoteUrl(dir, 'agent')).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
