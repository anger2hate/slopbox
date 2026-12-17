import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {basename, join} from 'node:path'

import {logs} from '#runner/wrappers/docker.js'
import {copyTree} from '#runner/util/fs.js'
import {masterHome} from '#runner/util/master-home.js'

/*
 * Everything slopbox knows about *driving the dsh agent itself*: seeding its durable home
 * (profiles, workspace.json) before boot, and polling its logs for the URL token once
 * running. Secret sealing (credentials/CA/api_proxy) is slopbox-runtime data and lives in
 * lib/secrets.js — this module reads and returns nothing secret.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Pulls the token out of dsh's URL line (e.g. "…/?token=abc_123-XYZ"); the most recent, or null.
export function extractToken(rawLogs) {
  const urlLines = String(rawLogs ?? '').split('\n').filter((line) => line.includes('dsh web:'))
  if (urlLines.length === 0) return null
  const match = urlLines.at(-1).match(/token=([A-Za-z0-9_-]+)/)
  return match ? match[1] : null
}

// The single authenticated dsh Web URL shape used for both delivery and browser opening.
export function webUrl(address, token) {
  return `http://${address}/?token=${token}`
}

// Poll the agent logs for dsh's URL token (up to ~90s); returns the token or null on deadline.
export async function waitForToken(box, {timeoutMs = 90000, intervalMs = 500, env = process.env, readLogs} = {}) {
  const {compose_path: composePath, project} = box.host
  const {service} = box.agent
  const poll = readLogs ?? (async () => logs({files: [composePath], project, service, env}))
  const result = await pollDshToken({
    poll,
    timeoutMs,
    intervalMs
  })
  return result.kind === 'token' ? result.token : null
}

/*
 * Generic token poller (spec §4.4): poll the latest logs for dsh's URL token, returning
 * {kind:'token', token}, {kind:'timeout'}, {kind:'stopped'}, or {kind:'interrupted'}. The
 * `hasExited` lifecycle probe and optional `signal` are adapters the caller supplies; this
 * module owns only polling.
 *
 * Contract:
 *   - poll the latest logs at `intervalMs` (default 500ms);
 *   - return immediately when a token is found;
 *   - optionally ask whether the resource has exited and return `stopped`;
 *   - return `interrupted` as soon as `signal` aborts (intentional Ctrl-C, not an exit);
 *   - retry transient log failures while waiting;
 *   - return `timeout` at the `timeoutMs` deadline (default 90s);
 *   - preserve the last polling error as `error` and the last log tail as `logs` (both
 *     are diagnostic context; the caller is responsible for keeping them credential-safe).
 */
export async function pollDshToken({
  poll,
  timeoutMs = 90000,
  intervalMs = 500,
  hasExited = () => false,
  signal = null
} = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  let lastLogs = null
  for (;;) {
    if (signal?.aborted) return {kind: 'interrupted'}
    let token = null
    try {
      const raw = await poll()
      lastLogs = raw
      token = extractToken(raw)
    } catch (cause) {
      lastError = cause // transient log read failure; keep polling.
    }
    if (token !== null) return {kind: 'token', token}
    if (signal?.aborted) return {kind: 'interrupted'}
    if (await hasExited()) return {kind: 'stopped', error: lastError, logs: lastLogs}
    if (Date.now() >= deadline) return {kind: 'timeout', error: lastError, logs: lastLogs}
    await sleep(intervalMs)
  }
}

// Return the box's agent dsh home, <box>/.slopbox/.dsh (in-container /root/.slopbox/dsh/default).
export function boxDshHome(box) {
  return join(box.host.store_path, '.dsh')
}

// Copies the master profile directory into the box's dsh home when it exists.
async function seedProfiles(box, master) {
  const src = join(master, 'profiles')
  if (!existsSync(src)) return
  await copyTree(src, join(boxDshHome(box), 'profiles'))
}

// Builds the durable workspace.json registering `workdir` as the default workspace.
function seedWorkspaceJson(workdir) {
  const now = new Date().toISOString()
  const id = randomUUID()
  return {
    unit: {name: 'workspace', version: 2},
    global: {
      initialized: true,
      defaultWorkspaceId: id,
      workspaceIds: [id],
      archivedSessionIds: [],
      pinnedSessionIds: []
    },
    tables: {
      workspaces: {
        [id]: {
          path: workdir,
          title: basename(workdir) || 'slopbox',
          sessionIds: [],
          createdAt: now,
          updatedAt: now
        }
      }
    }
  }
}

// Writes a seeded workspace.json if the box does not already have one.
async function seedWorkspace(box, workdir) {
  const dir = join(boxDshHome(box), 'storages')
  const file = join(dir, 'workspace.json')
  if (existsSync(file)) return
  await mkdir(dir, {recursive: true, mode: 0o700})
  const json = JSON.stringify(seedWorkspaceJson(workdir), null, 2) + '\n'
  await writeFile(file, json, {mode: 0o600})
}

/*
 * Seeds the box's dsh home with *agent-specific* durable bytes: the master profile tree and
 * a first-run workspace.json. It reads nothing slopbox-secret and returns nothing — secret
 * sealing (credentials + CA + api_proxy) is the runtime's job and lives in lib/secrets.js.
 *
 * Takes the resolved `box` facts object (path + workdir ride on it), not raw primitives.
 * The shared "master" dsh home the profiles copy from resolves here — DSH_HOME_MASTER,
 * defaulting to ~/.slopbox/dsh/default — and is none of the caller's business.
 */
export async function seedDshHome(box) {
  const {workdir} = box.agent
  const master = masterHome()
  await seedProfiles(box, master)
  await seedWorkspace(box, workdir)
}
