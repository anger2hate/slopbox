import {createHash} from 'node:crypto'
import {execFile, spawn} from 'node:child_process'
import {basename} from 'node:path'
import {fileURLToPath} from 'node:url'

import {parseMemUsageBytes} from '#runner/util/format.js'

// The agent service in docker/compose.yml, and the agent port it serves.
export const SERVICE = 'agent'
export const AGENT_PORT = 3080

// The service that publishes the agent UI port to the host: the guard (the agent sits on the internal proxy-net, where Docker won't publish ports; the guard relays to it).
export const UI_PUBLISH_SERVICE = 'guard'

// Every box's compose project name starts with this prefix (see projectName).
const PROJECT_PREFIX = 'slopbox_'

// The guard's stable address on the box's proxy-net (always the .10 host of that subnet).
export const GUARD_IP_SUFFIX = 10

// The agent's static address on the box's proxy-net (the .2 host; .1 is Docker's bridge gateway).
export const AGENT_IP_SUFFIX = 2

/*
 * Derives a deterministic /24 subnet for a box from its normalized path (the same
 * input projectName() hashes). The subnet is spread across the 10.0.0.0/8 private
 * range (65,536 /24s) and mapped by a 16-bit slice of the SHA-256 digest, so two
 * distinct box paths collide only with ~2^-16 probability — vastly better than the
 * earlier 16-bucket mapping, while staying deterministic so a box reuses its subnet
 * across restarts and never strands a network. The guard's IP is still stable
 * (10.x.y.10) so the agent's `dns:` forcing the guard as its resolver keeps working
 * for DNS logging. Residual risk: another tool on the host could already own a
 * 10.x.y.0/24 network, or two boxes could hash the same slice; both are vanishingly
 * unlikely but not impossible.
 *
 * TODO(network-override): allow pinning the subnet in .slopbox/config.yml (e.g. a
 * `network.subnet` key) so the default "just works" out of the box, but a user can
 * override it when the derived subnet collides with an existing network or another
 * box. The override must flow through start.js (readConfig) into SLOPBOX_SUBNET /
 * SLOPBOX_GUARD_IP, and the guard IP should stay the .10 host of whatever subnet is
 * chosen. See README ".slopbox/config.yml".
 */
export function proxySubnet(box) {
  const digest = createHash('sha256').update(box).digest()
  // Two digest bytes → an offset in [0, 65536). Byte 0 supplies the third octet, byte 1 the fourth.
  const third = digest[0]
  const fourth = digest[1]
  // Skip the near-universal 10.0.0.0/24 (Docker's own swarms/networks often start there).
  const [o3, o4] = third === 0 && fourth === 0 ? [0, 1] : [third, fourth]
  return `10.${o3}.${o4}.0/24`
}

// The guard's per-box IP, the .10 host of the subnet proxySubnet() derives.
export function guardIp(box) {
  return proxySubnet(box).replace(/\.0\/24$/, `.${GUARD_IP_SUFFIX}`)
}

// The agent's per-box IP, the .2 host of the subnet; statically assigned so its default route pins to the guard, closing the direct-internet hole (see egress-gateway.md).
export function agentIp(box) {
  return proxySubnet(box).replace(/\.0\/24$/, `.${AGENT_IP_SUFFIX}`)
}

// `slopbox list` matches this shape so it only reports box stacks, never unrelated projects.
export const PROJECT_NAME_PATTERN = /^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/

// True when `name` looks like one of our box project names.
export function isBoxProject(name) {
  return PROJECT_NAME_PATTERN.test(name)
}

// The compose file for every box stack lives at <repo>/docker/compose.yml.
export const COMPOSE_FILE = fileURLToPath(new URL('../../docker/compose.yml', import.meta.url))

// All compose commands run from the repo root (the parent of runner/).
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

// One path → one agent: the project derives from the normalized box path, so same-named boxes stay distinct.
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

// Runs `docker <args>` from the repo root; with `capture` resolves stdout, else streams and resolves undefined.
function runDocker(args, {capture = false, project, env = process.env} = {}) {
  const dockerArgs = project ? composeArgs(project, args) : args
  const opts = {cwd: repoRoot, env, stdio: capture ? 'pipe' : 'inherit'}

  if (capture) {
    return new Promise((resolve, reject) => {
      execFile('docker', dockerArgs, opts, (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr).trim()
          const base = `docker ${args.join(' ')} failed`
          reject(new Error(detail ? `${base}:\n${detail}` : base))
          return
        }
        resolve(String(stdout).trim())
      })
    })
  }

  return new Promise((resolve, reject) => {
    const child = spawn('docker', dockerArgs, opts)
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`docker ${args.join(' ')} exited with code ${code}`))
      }
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Pulls the token out of dsh's URL line (e.g. "…/?token=abc_123-XYZ"); the most recent, or null.
export function extractToken(logs) {
  const urlLines = String(logs ?? '').split('\n').filter((line) => line.includes('dsh web:'))
  if (urlLines.length === 0) return null
  const match = urlLines.at(-1).match(/token=([A-Za-z0-9_-]+)/)
  return match ? match[1] : null
}

/* Builds and starts the agent stack, forcing container recreation every time so a freshly-seeded secrets.key + SECRETS_ENCRYPTED blob are re-mounted/re-injected (an unchanged-but-already-running container keeps its stale bind mount and env, which broke decryption on re-up after the guard's delete-on-use unlinked the key). */
export function up({env, project} = {}) {
  return runDocker(['up', '-d', '--build', '--force-recreate'], {env, project})
}

// Stops and removes the agent stack.
export function down({env, project} = {}) {
  return runDocker(['down'], {env, project})
}

// Returns true if the agent service has a running container.
export async function isRunning({env, project} = {}) {
  const out = await runDocker(['ps', '-q', SERVICE], {capture: true, env, project})
  return out.length > 0
}

// Returns the published host address (e.g. "127.0.0.1:52186") for the agent UI port, published on the guard (UI_PUBLISH_SERVICE) and relayed to the agent.
export async function hostPort({env, project} = {}) {
  try {
    const out = await runDocker(['port', UI_PUBLISH_SERVICE, String(AGENT_PORT)], {capture: true, env, project})
    return out.split('\n').map((line) => line.trim()).find(Boolean) ?? null
  } catch {
    return null
  }
}

// Polls the agent logs for dsh's URL token (up to ~90s). Returns the token, or null on deadline.
export async function waitForToken({env, project, timeoutMs = 90000, intervalMs = 500, logs} = {}) {
  const readLogs = logs ?? (async () => runDocker(['logs', '--no-color', SERVICE], {capture: true, env, project}))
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

// Follows the agent's logs. Resolves with {code, signal} when the follow ends.
export function followLogs({env, project} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', composeArgs(project, ['logs', '-f', SERVICE]), {
      cwd: repoRoot,
      env,
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({code, signal}))
  })
}

// Lists compose projects via `docker compose ls --format json`. `all` includes stopped projects.
export async function composeLs({all = false, env = process.env} = {}) {
  const args = ['compose', 'ls', '--format', 'json', ...(all ? ['--all'] : [])]
  const out = String(await runDocker(args, {capture: true, env})).trim()
  if (!out) return []
  return JSON.parse(out)
}

// Per-box DISK (writable layers + distinct image sizes) and MEMORY; best-effort, resolving to 0 on failure.
export async function projectDiskAndMemory(project, {env = process.env} = {}) {
  const empty = {diskBytes: 0, memoryBytes: 0}
  try {
    const idsOut = await runDocker(['ps', '-a', '-q', '--filter', `label=com.docker.compose.project=${project}`], {capture: true, env})
    const ids = idsOut.split('\n').map((line) => line.trim()).filter(Boolean)
    if (ids.length === 0) return empty

    const containers = JSON.parse(await runDocker(['inspect', ...ids], {capture: true, env}))
    const imageIds = new Set()
    let diskBytes = 0
    const runningIds = []
    for (const container of containers) {
      diskBytes += container.SizeRw ?? 0
      if (container.Image) imageIds.add(container.Image)
      if (container.State?.Running) runningIds.push(container.Id)
    }

    if (imageIds.size > 0) {
      const images = JSON.parse(await runDocker(['inspect', ...imageIds], {capture: true, env}))
      diskBytes += images.reduce((sum, image) => sum + (image.Size ?? 0), 0)
    }

    let memoryBytes = 0
    if (runningIds.length > 0) {
      const stats = await runDocker(['stats', '--no-stream', '--format', '{{json .}}', ...runningIds], {capture: true, env})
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
