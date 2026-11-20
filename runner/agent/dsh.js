import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename, join} from 'node:path'

import {logs} from '#runner/wrappers/docker.js'
import {copyTree} from '#runner/util/fs.js'

/*
 * Everything slopbox knows about *driving the dsh agent itself*: seeding its durable home
 * (profiles, workspace.json) before boot, and polling its logs for the URL token once
 * running. Secret sealing (credentials/CA/api_proxy) is slopbox-runtime state and lives in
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

// Polls the agent logs for dsh's URL token (up to ~90s). Returns the token, or null on deadline. Takes the resolved `box` facts object for the compose file/project/service, plus the compose `env` built downstream — dsh.js no longer re-imports the service name or compose path; it reads them off `box`.
export async function waitForToken(box, {timeoutMs = 90000, intervalMs = 500, env = process.env, readLogs} = {}) {
  const {compose_file: composeFile, project} = box.host
  const {service} = box.agent
  const poll = readLogs ?? (async () => logs({files: [composeFile], project, service, env}))
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let token = null
    try {
      token = extractToken(await poll())
    } catch {
      // The container may not be producing logs yet; retry.
    }
    if (token !== null) return token
    if (Date.now() >= deadline) return null
    await sleep(intervalMs)
  }
}

// The box's agent dsh home lives at <box>/.slopbox/.dsh (mounted at /root/.dsh). Takes the resolved box facts object; the config dir is read off `box.host.config_dir`.
export function boxDshHome(box) {
  return join(box.host.config_dir, '.dsh')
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
 * Seeds the box's dsh home with *agent-specific* durable state: the master profile tree and
 * a first-run workspace.json. It reads nothing slopbox-secret and returns nothing — secret
 * sealing (credentials + CA + api_proxy) is the runtime's job and lives in lib/secrets.js.
 *
 * Takes the resolved `box` facts object (path + workdir ride on it), not raw primitives.
 * The shared "master" dsh home the profiles copy from resolves here — DSH_HOME_MASTER,
 * defaulting to ~/.dsh — and is none of the caller's business.
 */
export async function seedDshHome(box) {
  const {workdir} = box.agent
  const master = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
  await seedProfiles(box, master)
  await seedWorkspace(box, workdir)
}
