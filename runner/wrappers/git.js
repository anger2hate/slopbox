import {spawn} from 'node:child_process'
import {execa} from 'execa'

import {log, redact} from '#runner/util/renderer.js'
import {createBoundedBuffer, createLineBuffer} from '#runner/util/subprocess.js'

// The bounded tail retained for structured failures.
const TAIL_MAX = 4000

// Internal git ops capture stdout + a bounded stderr tail, forwarding stderr at verbosity ≥ 1.
async function runGit(args, {cwd, capture = true} = {}) {
  let stdoutBuf = capture ? '' : createBoundedBuffer(TAIL_MAX)
  const stderrTail = createBoundedBuffer(TAIL_MAX)
  const lines = createLineBuffer((line) => log.child('git', line))

  const subprocess = execa('git', args, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    buffer: false,
    reject: false,
    stripFinalNewline: false
  })

  subprocess.stdout.on('data', (chunk) => {
    if (capture) stdoutBuf += chunk.toString()
    else stdoutBuf.write(chunk)
  })
  subprocess.stderr.on('data', (chunk) => {
    stderrTail.write(chunk)
    lines.write(chunk)
  })

  const result = await subprocess
  lines.end()

  if (result.failed) {
    const detail = redact(String(stderrTail.value).trim())
    const base = `git ${args.join(' ')} failed`
    throw new Error(detail ? `${base}:\n${detail}` : base)
  }
  return capture ? stdoutBuf.trim() : undefined
}

/* Best-effort, silent `git fetch <remote>`. Captured (no inherited stdio) so it never pollutes the
   passthrough stream; resolves `false` (never throws) when there is nothing to fetch or the fetch
   fails — a remote is frequently unreachable (spec git §5), and a background sync must not block
   the command the user actually asked for. */
export async function fetchRemote(remote, cwd) {
  try {
    await runGit(['fetch', remote], {cwd, capture: false})
    return true
  } catch {
    return false
  }
}

// Clone src into dest via git clone; resolves on clean exit and reports the lifecycle event.
export async function clone(src, dest) {
  await runGit(['clone', src, dest], {capture: false})
  log.info(`cloned agent repo to ${dest}`)
}

/* `slopbox git <args...>` passthrough: run the user's git with cwd set to the box workdir,
   inheriting stdio and resolving with git's own exit code (not an aggregate or deduced one).
   Deliberate byte-exact delegation (spec §3.2): no capture, color, prefix, redaction, or
   reclassification. A spawn `error` (git binary missing) rejects. */
export function runGitPassThrough({cwd, args}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {cwd, stdio: 'inherit'})
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({code: signal ? null : (code ?? 1), signal: signal ?? null})
    })
  })
}

// Read `remote.<name>.url` from a repo's config; null when absent (or not a repo).
export async function gitRemoteUrl(repoPath, name) {
  try {
    const out = await runGit(['config', '--get', `remote.${name}.url`], {cwd: repoPath})
    return out
  } catch {
    return null
  }
}

// Read a config key as `git` sees it at cwd (local+global+system+includes); null when absent.
export async function gitConfigGet(repoPath, key) {
  try {
    return await runGit(['config', '--get', key], {cwd: repoPath})
  } catch {
    return null
  }
}

// Set a key in a repo's *local* config (into `.git/config`), never the global one.
export function gitConfigSetLocal(repoPath, key, value) {
  return runGit(['config', '--local', key, value], {cwd: repoPath})
}

/* Identity/config keys carried from a repo's origin into a freshly-cloned workdir. `git clone`
   copies `remote.origin.url` and core settings, but deliberately does NOT carry author identity
   (`user.name`/`user.email`) or local signing config — so the agent's clone would otherwise
   commit as the container default, not the author. This is a conservative allowlist: identity
   plus the safe bits an author expects to "just work", with everything secret-bearing
   (remotes, hooks, url.*rewrites, proxies, credential refs, and command strings like
   `core.sshCommand` that could embed a key path) excluded on purpose. */
const IDENTITY_KEYS = [
  'user.name',
  'user.email',
  'user.signingkey',
  'commit.gpgsign',
  'tag.gpgsign',
  'core.autocrlf',
  'core.fileMode'
]

/* After `clone(src, dest)`, copy the origin repo's allowlisted author/config into the clone's
   local config. Idempotent and best-effort per key: a missing key in origin is skipped, and a
   failure to read one key never aborts the copy of the rest. */
export async function copyOriginIdentity(src, dest) {
  for (const key of IDENTITY_KEYS) {
    const value = await gitConfigGet(src, key)
    if (value === null || value === '') continue
    await gitConfigSetLocal(dest, key, value)
  }
}

// Run a `git remote ...` subcommand in the host repo (used by the agent-remote wiring).
export function gitRemoteCommand(repoPath, args) {
  return runGit(['remote', ...args], {cwd: repoPath})
}
