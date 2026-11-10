import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename, join} from 'node:path'

import {logs} from '#runner/wrappers/docker.js'
import {CONFIG_DIR} from '#runner/config.js'
import {readMasterCredentials, sealSecrets, writeSecretsKey} from '#runner/lib/secrets.js'
import {ensureBoxCa} from '#runner/lib/ca.js'
import {resolveServices} from '#runner/lib/services.js'
import {copyTree} from '#runner/util/fs.js'

/*
 * Everything slopbox knows about driving the dsh agent: seeding its durable home
 * (profiles, workspace.json, credentials/CA/services payload) before boot, and polling
 * its logs for the URL token once running.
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
  const {composeFile: file, project, service} = box
  const poll = readLogs ?? (async () => logs({file, project, service, env}))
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

// The box's agent dsh home lives at <box>/.slopbox/.dsh (mounted at /root/.dsh). Takes the resolved box facts object; the box path is read off `box.path`.
export function boxDshHome(box) {
  return join(box.path, CONFIG_DIR, '.dsh')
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
 * Seeds the box's dsh home, returning {secretsBlob, secretsKey} for the compose env.
 * secretsBlob is the AES-256-GCM ciphertext (SECRETS_ENCRYPTED); secretsKey is the raw key
 * written to the box's key file, which the guard deletes on first use
 * (docs/guard-services/README.md). The sealed payload carries the master credentials, the
 * box's internal CA key+cert, and the resolved `services` allowlist; the CA's public cert is
 * also persisted at <box>/.slopbox/ca/ca.crt for the agent to mount and trust.
 *
 * Takes the resolved `box` facts object (path + workdir ride on it), not raw primitives.
 * The shared "master" dsh home (profiles + credentials) every box seeds from is resolved
 * here — DSH_HOME_MASTER, defaulting to ~/.dsh — and is none of the caller's business.
 */
export async function seedDshHome(box) {
  const {path, workdir} = box
  const master = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
  await seedProfiles(box, master)
  const credentials = await readMasterCredentials(master)
  const services = await resolveServices(path)
  const ca = await ensureBoxCa(path)
  const {blob, key} = sealSecrets(JSON.stringify({credentials, ca, services}))
  await seedWorkspace(box, workdir)
  await writeSecretsKey(path, key)
  return {secretsBlob: blob, secretsKey: key, refs: credentials?.refs ?? {}, services}
}
