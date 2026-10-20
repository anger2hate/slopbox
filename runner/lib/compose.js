import {createHash} from 'node:crypto'
import {execFile, spawn} from 'node:child_process'
import {basename} from 'node:path'
import {fileURLToPath} from 'node:url'

import {parseMemUsageBytes} from '#runner/util/format.js'

// The agent service in docker/compose.yml, and the relay port the stack
// publishes on a random free host port.
export const SERVICE = 'agent'
export const RELAY_PORT = 3090

// Every box's compose project name starts with this prefix (see projectName).
const PROJECT_PREFIX = 'slopbox_'

// A box project name is `slopbox_<dirname>-<hash8>` (see projectName below).
// `slopbox list` matches this exact shape so it only reports box stacks and
// never a user's unrelated compose project that happens to share the prefix.
export const PROJECT_NAME_PATTERN = /^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/

// True when `name` looks like one of our box project names.
export function isBoxProject(name) {
  return PROJECT_NAME_PATTERN.test(name)
}

// The compose file for every box stack lives at <repo>/docker/compose.yml.
// It is passed to every `docker compose` invocation via -f, so the commands
// work from any working directory.
export const COMPOSE_FILE = fileURLToPath(new URL('../../docker/compose.yml', import.meta.url))

// All compose commands run from the repo root (the parent of runner/).
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

// One path → one agent (see README): the compose project is derived from
// the normalized box path, so different boxes get disjoint container sets
// and the same box always resumes the same stack.
//
// The name is `slopbox_<dirname>-<hash>`: the box's own (sanitized) base
// directory name for humans reading `docker ps`, plus a hash prefix of the
// full normalized path so that same-named boxes in different parents stay
// distinct. Project names must match [a-z0-9_-]+ and start with a letter
// or digit, so the dirname segment is lowercased, invalid characters are
// collapsed to '-', and its length is capped.
export function projectName(box) {
  const slug = basename(box)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '')
  const digest = createHash('sha256').update(box).digest('hex').slice(0, 8)
  return `${PROJECT_PREFIX}${slug || 'box'}-${digest}`
}

// Builds `docker compose -f <file> [-p <project>] <args...>`.
function composeArgs(project, args) {
  const base = ['compose', '-f', COMPOSE_FILE]
  return project ? [...base, '-p', project, ...args] : [...base, ...args]
}

// The compose file guards its tunables with `:?`, so ANY command — even
// `ps` or `down`, which locate the stack purely by project labels — fails
// when SLOPBOX_* is unset (e.g. `slopbox stop` in a fresh shell). Fill in
// placeholders; real values from the caller always win, and `up` still
// requires the caller's env to be correct.
const PLACEHOLDER_ENV = {
  SLOPBOX_PATH: '/slopbox',
  SLOPBOX_MODE: 'dir',
  SLOPBOX_MOUNT: '/slopbox',
  SLOPBOX_WORKDIR: '/slopbox'
}

function composeEnv(env) {
  return {...PLACEHOLDER_ENV, ...env}
}

// Runs `docker compose <args>` from the repo root, streaming output to the
// user. Resolves when the command succeeds.
function composeVisible(args, {env = process.env, project} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', composeArgs(project, args), {
      cwd: repoRoot,
      env: composeEnv(env),
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`docker compose ${args.join(' ')} exited with code ${code}`))
      }
    })
  })
}

// Runs `docker compose <args>` from the repo root and captures stdout.
// On failure, rejects with the command's stderr (if any) as the message.
function composeOutput(args, {env = process.env, project} = {}) {
  return new Promise((resolve, reject) => {
    execFile('docker', composeArgs(project, args), {cwd: repoRoot, env: composeEnv(env)}, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr).trim()
        const base = `docker compose ${args.join(' ')} failed`
        reject(new Error(detail ? `${base}:\n${detail}` : base))
        return
      }
      resolve(String(stdout).trim())
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Pulls the token out of dsh's URL line, e.g.
//   dsh web: http://127.0.0.1:3080/?token=abc_123-XYZ
// Returns the token from the most recent such line (dsh may restart and
// print a new one), or null if the logs contain none yet.
export function extractToken(logs) {
  const urlLines = String(logs ?? '').split('\n').filter((line) => line.includes('dsh web:'))
  if (urlLines.length === 0) return null
  const match = urlLines.at(-1).match(/token=([A-Za-z0-9_-]+)/)
  return match ? match[1] : null
}

// Builds and starts the agent stack.
export function up({env, project} = {}) {
  return composeVisible(['up', '-d', '--build'], {env, project})
}

// Stops and removes the agent stack (docker compose down).
export function down({env, project} = {}) {
  return composeVisible(['down'], {env, project})
}

// Returns true if the agent service has a running container.
export async function isRunning({env, project} = {}) {
  const out = await composeOutput(['ps', '-q', SERVICE], {env, project})
  return out.length > 0
}

// Returns the published host address (e.g. "127.0.0.1:52186") for the relay
// port, or null if the port is not published.
export async function hostPort({env, project} = {}) {
  try {
    const out = await composeOutput(['port', SERVICE, String(RELAY_PORT)], {env, project})
    return out.split('\n').map((line) => line.trim()).find(Boolean) ?? null
  } catch {
    return null
  }
}

// Polls the agent logs for dsh's URL token, up to ~90s (a cold start can
// take well over 30s). Returns the token, or null if dsh had not printed it
// by the deadline. `logs` is injectable for tests; by default it reads the
// compose logs.
export async function waitForToken({env, project, timeoutMs = 90000, intervalMs = 500, logs} = {}) {
  const readLogs = logs ?? (async () => composeOutput(['logs', '--no-color', SERVICE], {env, project}))
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let token = null
    try {
      token = extractToken(await readLogs())
    } catch {
      // The container may not be producing logs yet; retry.
    }
    if (token !== null) return token
    if (Date.now() >= deadline) return null
    await sleep(intervalMs)
  }
}

// Follows the agent's logs (docker compose logs -f). Resolves with
// {code, signal} when the follow ends, e.g. when the user hits Ctrl-C.
export function followLogs({env, project} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', composeArgs(project, ['logs', '-f', SERVICE]), {
      cwd: repoRoot,
      env: composeEnv(env),
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({code, signal}))
  })
}

// Runs a raw `docker <args...>` invocation (no compose file / project plumbing)
// and resolves with its stdout. Used by the list command, which talks to the
// daemon directly rather than through this repo's compose file.
function dockerExec(args, {env = process.env} = {}) {
  return new Promise((resolve, reject) => {
    execFile('docker', args, {env}, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr).trim()
        reject(new Error(detail || `docker ${args.join(' ')} failed`))
        return
      }
      resolve(String(stdout))
    })
  })
}

// Lists compose projects via `docker compose ls --format json`. Mirrors the
// upstream JSON shape: an array of {Name, Status, ConfigFiles}. `all` passes
// `--all` so stopped/exited projects are included too. Resolves to [] when the
// daemon reports nothing (the JSON is an empty array).
export async function composeLs({all = false, env = process.env} = {}) {
  const args = ['compose', 'ls', '--format', 'json', ...(all ? ['--all'] : [])]
  const out = String(await dockerExec(args, {env})).trim()
  if (!out) return []
  return JSON.parse(out)
}

// Gathers per-box resource usage for `slopbox list`'s DISK / MEMORY columns.
//
// DISK is how much space the box occupies on disk: the sum of every
// container's writable layer (SizeRw) plus the size of each distinct image the
// project's containers use. MEMORY is the aggregate live memory of the box's
// running containers (from `docker stats --no-stream`).
//
// Every probe is best-effort: if the project has no containers, or any docker
// call fails, the corresponding value is 0 rather than aborting the listing.
export async function projectDiskAndMemory(project, {env = process.env} = {}) {
  const empty = {diskBytes: 0, memoryBytes: 0}
  try {
    const idsOut = await dockerExec(['ps', '-a', '-q', '--filter', `label=com.docker.compose.project=${project}`], {env})
    const ids = idsOut.split('\n').map((line) => line.trim()).filter(Boolean)
    if (ids.length === 0) return empty

    const containers = JSON.parse(await dockerExec(['inspect', ...ids], {env}))
    const imageIds = new Set()
    let diskBytes = 0
    const runningIds = []
    for (const container of containers) {
      diskBytes += container.SizeRw ?? 0
      if (container.Image) imageIds.add(container.Image)
      if (container.State?.Running) runningIds.push(container.Id)
    }

    if (imageIds.size > 0) {
      const images = JSON.parse(await dockerExec(['inspect', ...imageIds], {env}))
      diskBytes += images.reduce((sum, image) => sum + (image.Size ?? 0), 0)
    }

    let memoryBytes = 0
    if (runningIds.length > 0) {
      const stats = await dockerExec(['stats', '--no-stream', '--format', '{{json .}}', ...runningIds], {env})
      for (const line of stats.split('\n')) {
        const text = line.trim()
        if (!text) continue
        try {
          memoryBytes += parseMemUsageBytes(JSON.parse(text).MemUsage)
        } catch {
          // A malformed stats line should not fail the whole listing.
        }
      }
    }

    return {diskBytes, memoryBytes}
  } catch {
    return empty
  }
}
