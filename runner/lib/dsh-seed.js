import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'

import {generateProxyToken, buildFakeCredentials, GUARD_CREDENTIAL_REF} from '#runner/lib/build.js'
import {readYaml, writeYaml} from '#runner/util/yaml.js'
import {CONFIG_DIR} from '#runner/lib/mode.js'

// Recursively copies a directory tree (Node ships no cross-version `cp` here).
async function copyTree(src, dest) {
  const s = await stat(src)
  if (s.isDirectory()) {
    await mkdir(dest, {recursive: true})
    const entries = await readdir(src)
    for (const entry of entries) {
      await copyTree(join(src, entry), join(dest, entry))
    }
  } else {
    await mkdir(dirname(dest), {recursive: true})
    await writeFile(dest, await readFile(src), {mode: s.mode & 0o777})
  }
}

// The box's agent dsh home lives at <box>/.slopbox/.dsh (mounted at /root/.dsh).
export function boxDshHome(box) {
  return join(box, CONFIG_DIR, '.dsh')
}

// Copies the master profile directory into the box's dsh home when it exists.
async function seedProfiles(box, master) {
  const src = join(master, 'profiles')
  if (!existsSync(src)) return
  await copyTree(src, join(boxDshHome(box), 'profiles'))
}

// The ref name the agent's model route resolves; it gets a fake value (the proxy token) under this same name.
const FAKE_REF = process.env.SLOPBOX_UPSTREAM_KEY_REF || GUARD_CREDENTIAL_REF

// Reuses the box's existing proxy token so the agent and guard keep agreeing across restarts; returns it or null.
async function existingProxyToken(box) {
  const file = join(boxDshHome(box), '.credentials.yaml')
  if (!existsSync(file)) return null
  try {
    const data = await readYaml(file)
    const key = data?.refs?.[FAKE_REF]
    return typeof key === 'string' && key.length > 0 ? key : null
  } catch {
    return null
  }
}

// Writes a fake credentials file: the agent sees only a proxy token, never the real upstream key.
async function seedFakeCredentials(box) {
  const token = await existingProxyToken(box) || generateProxyToken()
  const file = join(boxDshHome(box), '.credentials.yaml')
  await mkdir(boxDshHome(box), {recursive: true, mode: 0o700})
  await writeYaml(file, buildFakeCredentials(token, FAKE_REF))
  // `writeYaml` creates the file 644; DSH's credentials provider refuses to load a key readable by others, so chmod after writing.
  await chmod(file, 0o600)
  return token
}

// Reads the real upstream key the guard needs from the master credentials, or undefined when absent.
async function readUpstreamKey(master) {
  const src = join(master, '.credentials.yaml')
  if (!existsSync(src)) return undefined
  const data = await readYaml(src)
  const key = data?.refs?.[FAKE_REF]
  return typeof key === 'string' && key.length > 0 ? key : undefined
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

// Seeds shared profiles + a fake credential + a default workspace, returning {proxyKey, upstreamKey} for the guard.
export async function seedDshHome(box, workdir, master) {
  await seedProfiles(box, master)
  const proxyKey = await seedFakeCredentials(box)
  const upstreamKey = await readUpstreamKey(master)
  await seedWorkspace(box, workdir)
  return {proxyKey, upstreamKey}
}
