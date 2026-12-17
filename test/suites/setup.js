import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, writeFile, stat as statFile, rm, realpath, symlink} from 'node:fs/promises'
import {homedir, tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import * as docker from '#runner/wrappers/docker.js'
import {
  masterHome,
  prepareMasterHome,
  authContainerName,
  authLabels,
  AUTH_IMAGE_TAG
} from '#runner/agent/home.js'
import {pollDshToken, waitForToken} from '#runner/agent/dsh.js'
import {setup, runArgsFor} from '#runner/actions/setup.js'
import {shouldAutoOpen, promptToOpen} from '#runner/wrappers/open.js'
import {setOutput, setError} from '#runner/util/renderer.js'

vi.mock('#runner/wrappers/docker.js', () => ({
  build: vi.fn(),
  runDetached: vi.fn(),
  containerLogs: vi.fn(),
  publishedPort: vi.fn(),
  inspect: vi.fn(),
  stop: vi.fn(),
  remove: vi.fn()
}))

vi.mock('#runner/wrappers/open.js', () => ({
  shouldAutoOpen: vi.fn(() => false),
  promptToOpen: vi.fn()
}))

const HOME = '/tmp/master-home'
const NO_SUCH = new Error('Error: No such object: container')
const RUNNING = JSON.stringify([{State: {Running: true}}])
const EXITED = JSON.stringify([{State: {Running: false}}])
const DAEMON_DOWN = new Error('Cannot connect to the Docker daemon')

// Deterministic inspect sequence consumed in order, repeating the last (Error or JSON string).
function inspectSequence(responses) {
  let i = 0
  docker.inspect.mockReset()
  docker.inspect.mockImplementation(async () => {
    const r = responses[Math.min(i, responses.length - 1)]
    i += 1
    if (r instanceof Error) throw r
    return r
  })
}

async function tempDir(prefix) {
  return await mkdtemp(join(tmpdir(), prefix))
}

describe('home resolution and preparation', () => {
  it('defaults to ~/.slopbox/dsh/default when DSH_HOME_MASTER is unset', () => {
    expect(masterHome({})).toBe(join(homedir(), '.slopbox', 'dsh', 'default'))
  })

  it('prefers DSH_HOME_MASTER and ignores DSH_HOME', () => {
    expect(masterHome({DSH_HOME_MASTER: '/x/.dsh', DSH_HOME: '/in-container'})).toBe('/x/.dsh')
  })

  it('creates a missing master home with mode 0700 without pre-creating credentials', async () => {
    const root = await tempDir('slopbox-auth-home-')
    const home = join(root, '.dsh')
    try {
      await prepareMasterHome(home)
      expect((await statFile(home)).mode & 0o777).toBe(0o700)
      expect(existsSync(join(home, '.credentials.yaml'))).toBe(false)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('does not chmod an existing directory', async () => {
    const root = await tempDir('slopbox-auth-home-')
    const home = join(root, '.dsh')
    try {
      await mkdir(home, {mode: 0o755})
      await prepareMasterHome(home)
      expect((await statFile(home)).mode & 0o777).toBe(0o755)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('returns a canonical absolute path (resolves symlinks) for a given home', async () => {
    const root = await tempDir('slopbox-auth-home-')
    const real = join(root, 'real-home')
    const link = join(root, 'link-home')
    try {
      await mkdir(real, {recursive: true})
      await symlink(real, link)
      expect(await prepareMasterHome(link)).toBe(await realpath(real))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('derives a deterministic container name and non-secret labels from the path', () => {
    const name = authContainerName(HOME)
    expect(name).toMatch(/^slopbox-auth-[0-9a-f]{12}$/)
    expect(authContainerName(HOME)).toBe(name)
    expect(authLabels(HOME)).toEqual({
      'slopbox.auth': 'true',
      'slopbox.auth.home': name.slice('slopbox-auth-'.length)
    })
  })
})

describe('pollDshToken', () => {
  it('returns the token as soon as it appears', async () => {
    let calls = 0
    const poll = async () => {
      calls += 1
      return calls >= 2 ? 'dsh web: http://127.0.0.1:3080/?token=tok123' : 'booting...'
    }
    await expect(pollDshToken({poll, intervalMs: 1})).resolves.toEqual({kind: 'token', token: 'tok123'})
    expect(calls).toBe(2)
  })

  it('returns timeout at the deadline, preserving the last log tail', async () => {
    const result = await pollDshToken({poll: async () => 'booting...', timeoutMs: 10, intervalMs: 2})
    expect(result.kind).toBe('timeout')
    expect(result.logs).toBe('booting...')
  })

  it('retries transient log failures', async () => {
    let calls = 0
    const poll = async () => {
      calls += 1
      if (calls === 1) throw new Error('no logs yet')
      return 'dsh web: http://127.0.0.1:3080/?token=tok123'
    }
    await expect(pollDshToken({poll, intervalMs: 1})).resolves.toEqual({kind: 'token', token: 'tok123'})
  })

  it('returns stopped on early exit, preserving the last error and logs', async () => {
    const result = await pollDshToken({
      poll: async () => { throw new Error('container gone') },
      hasExited: async () => true,
      intervalMs: 1
    })
    expect(result.kind).toBe('stopped')
    expect(result.error.message).toBe('container gone')
  })

  it('returns interrupted when the signal aborts, without waiting for the deadline', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await pollDshToken({
      poll: async () => 'booting...',
      timeoutMs: 90000,
      intervalMs: 500,
      signal: controller.signal
    })
    expect(result.kind).toBe('interrupted')
  })
})

describe('waitForToken (compat adapter)', () => {
  const boxStub = {
    host: {compose_path: '/repo/docker/compose.yaml', project: 'p'},
    agent: {service: 'agent'}
  }

  it('maps token to the token; timeout to null', async () => {
    await expect(waitForToken(boxStub, {
      readLogs: async () => 'dsh web: http://x/?token=tok',
      intervalMs: 1
    })).resolves.toBe('tok')
    await expect(waitForToken(boxStub, {
      readLogs: async () => 'booting...',
      timeoutMs: 5,
      intervalMs: 1
    })).resolves.toBeNull()
  })
})

describe('runArgsFor (docker arguments)', () => {
  const labels = {'slopbox.auth': 'true', 'slopbox.auth.home': 'abc123'}

  it('emits exactly one host bind and all required overrides', () => {
    const args = runArgsFor(HOME, 'slopbox-auth-abc123', labels)

    expect(args).toContain('--init')
    expect(args).toContain('--name')
    expect(args).toContain('slopbox-auth-abc123')
    expect(args).toContain('--entrypoint')
    expect(args).toContain('/usr/local/bin/setup-entrypoint.sh')
    expect(args).toContain('--workdir')
    expect(args).toContain('/tmp')
    expect(args).toContain(AUTH_IMAGE_TAG)

    expect(args).toContain('--volume')
    expect(args).toContain(`${HOME}:/dsh-home`)
    expect(args).toContain('--env')
    expect(args).toContain('DSH_HOME=/dsh-home')

    // The setup entrypoint owns the dsh flags; run args carry runtime facts only.
    expect(args).not.toContain('--profile')
    expect(args).not.toContain('--patch')
    expect(args).not.toContain('--no-open')

    // Run as root (image default): no --user, no cap/privilege restrictions.
    expect(args).not.toContain('--user')
    expect(args).not.toContain('--cap-drop')
    expect(args).not.toContain('--security-opt')

    expect(args.filter((a) => a === '--volume')).toHaveLength(1)
    expect(args.filter((a) => a === '--publish')).toHaveLength(1)
    expect(args).toContain('127.0.0.1::3080')
  })

  it('emits no project, socket, manifest, CA, sealed-secret, or provider-key inputs', () => {
    const args = runArgsFor(HOME, 'slopbox-auth-abc123', labels).join(' ')
    for (const forbidden of [
      'SLOPBOX_SECRETS_ENCRYPTED',
      'SLOPBOX_SECRETS_KEY',
      'secrets.key',
      'manifest.json',
      'ca.crt',
      '/var/run/docker.sock',
      'API_KEY',
      '--privileged',
      '--cap-add',
      'SLOPBOX_WORKDIR'
    ]) {
      expect(args).not.toContain(forbidden)
    }
  })
})

describe('setup lifecycle and cleanup', () => {
  let lines
  let errors
  let root
  let stopped

  beforeEach(async () => {
    lines = []
    errors = []
    stopped = false
    setOutput((...args) => lines.push(...args))
    setError((...args) => errors.push(...args))
    root = await tempDir('slopbox-auth-run-')
    vi.stubEnv('DSH_HOME_MASTER', join(root, '.dsh'))

    docker.build.mockReset().mockResolvedValue(undefined)
    docker.runDetached.mockReset().mockResolvedValue('cid123')
    docker.containerLogs.mockReset().mockResolvedValue('dsh web: http://127.0.0.1:3080/?token=tok456')
    docker.publishedPort.mockReset().mockResolvedValue('127.0.0.1:52184')
    docker.stop.mockReset().mockImplementation(async () => { stopped = true })
    docker.remove.mockReset().mockResolvedValue(undefined)

    // inspect: duplicate check rejects "not found", then running until stop() flags teardown.
    docker.inspect.mockReset()
    docker.inspect.mockRejectedValueOnce(NO_SUCH)
    docker.inspect.mockImplementation(async () => {
      if (stopped) throw NO_SUCH
      return RUNNING
    })
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, {recursive: true, force: true})
  })

  it('surfaces a cleanup failure on Ctrl-C instead of claiming removal', async () => {
    docker.remove.mockRejectedValue(new Error('permission denied'))

    const timer = setTimeout(() => process.emit('SIGINT'), 60)
    try {
      await expect(setup()).rejects.toThrow(/failed to remove/)
    } finally {
      clearTimeout(timer)
    }
    expect(lines.join('\n')).not.toContain('setup container stopped and removed')
  })

  it('treats an in-flight --rm removal as a successful cleanup', async () => {
    // `docker rm --force` racing the daemon's --rm auto-removal: "already in progress".
    docker.remove.mockRejectedValue(new Error('removal of container slopbox-auth-x is already in progress'))

    const timer = setTimeout(() => process.emit('SIGINT'), 60)
    try {
      await setup()
    } finally {
      clearTimeout(timer)
    }

    expect(docker.remove).toHaveBeenCalled()
    expect(errors.join('\n')).toContain('setup container stopped and removed')
    expect(errors.join('\n')).not.toContain('failed to remove')
  })

  it('distinguishes an interrupted startup (Ctrl-C before URL) from a timeout', async () => {
    docker.containerLogs.mockResolvedValue('booting...')
    const timer = setTimeout(() => process.emit('SIGINT'), 30)
    try {
      await setup()
    } finally {
      clearTimeout(timer)
    }
    // Did not wait 90s and did not throw a timeout; printed the interrupted notice instead.
    expect(errors.join('\n')).toContain('setup interrupted')
    expect(lines.join('\n')).not.toContain('http://127.0.0.1')
  })

  it('aborts when Ctrl-C arrives during the browser-open prompt (onInterrupt)', async () => {
    // Raw mode has swallowed the SIGINT as a byte; the prompt forwards it to the controller.
    shouldAutoOpen.mockReturnValueOnce(true)
    promptToOpen.mockImplementationOnce(async (_url, opts) => { opts.onInterrupt() })

    await setup()

    expect(promptToOpen).toHaveBeenCalledWith(
      expect.stringContaining('http://127.0.0.1:52184/?token=tok456'),
      expect.objectContaining({idleMs: 0, onInterrupt: expect.any(Function)})
    )
    expect(docker.stop).toHaveBeenCalledWith({name: expect.stringMatching(/^slopbox-auth-/), timeout: 10})
    expect(errors.join('\n')).toContain('setup interrupted')
  })

  it('fails with safe recovery instructions on a duplicate setup container', async () => {
    const homePath = join(root, '.dsh')
    await mkdir(homePath, {recursive: true})
    const canonical = await realpath(homePath)
    docker.inspect.mockReset()
    docker.inspect.mockResolvedValue(JSON.stringify([{
      State: {Running: true},
      Config: {Labels: authLabels(canonical)}
    }]))

    const outcome = setup()
    await expect(outcome).rejects.toThrow(/already running/)
    await expect(outcome).rejects.toThrow(/docker rm -f/)
    expect(docker.build).not.toHaveBeenCalled()
  })

  it('reports a name collision without suggesting deletion for an unlabelled container', async () => {
    docker.inspect.mockReset()
    docker.inspect.mockResolvedValue(JSON.stringify([{State: {Running: true}, Config: {Labels: {}}}]))

    const outcome = setup()
    await expect(outcome).rejects.toThrow(/not a slopbox setup/)
    await expect(outcome).rejects.not.toThrow(/docker rm -f/)
    expect(docker.build).not.toHaveBeenCalled()
  })

  it('propagates an unexpected inspect failure rather than treating it as exit', async () => {
    // First inspect is the duplicate check (not found); the poll then hits a daemon failure.
    inspectSequence([NO_SUCH, DAEMON_DOWN])

    await expect(setup()).rejects.toThrow(/could not inspect/)
  })

  it('throws and stops on early container exit before the URL prints, with diagnostics', async () => {
    docker.containerLogs.mockResolvedValue('booting...\nsome boot error')
    inspectSequence([NO_SUCH, EXITED])

    const outcome = setup()
    await expect(outcome).rejects.toThrow(/exited before printing its URL/)
    await expect(outcome).rejects.toThrow(/some boot error/)
    expect(docker.stop).toHaveBeenCalled()
  })

  it('throws on URL timeout and still attempts cleanup', async () => {
    docker.inspect.mockReset()
    docker.inspect.mockRejectedValueOnce(NO_SUCH)
    docker.inspect.mockImplementation(async () => {
      if (stopped) throw NO_SUCH
      return RUNNING
    })
    docker.containerLogs.mockResolvedValue('booting...')

    await expect(setup({timeoutMs: 10, intervalMs: 2})).rejects.toThrow(/timed out/)
    expect(docker.stop).toHaveBeenCalled()
  })

  it('preserves the master home across a failed run', async () => {
    const home = join(root, '.dsh')
    await mkdir(home, {recursive: true})
    await writeFile(join(home, 'keep.txt'), 'keep')
    docker.containerLogs.mockResolvedValue('booting...')

    await expect(setup({timeoutMs: 10, intervalMs: 2})).rejects.toThrow()
    expect(existsSync(join(home, 'keep.txt'))).toBe(true)
  })
})
