import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'

import {sealSecrets} from '#runner/lib/build.js'
import {readYaml} from '#runner/util/yaml.js'
import {CONFIG_DIR} from '#runner/lib/mode.js'
import {ensureBoxCa} from '#runner/lib/ca.js'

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

// Reads the whole master credentials object; the guard's encrypted SECRETS_ENCRYPTED is built from this. Returns {} when absent.
async function readMasterCredentials(master) {
  const src = join(master, '.credentials.yaml')
  if (!existsSync(src)) return {}
  try {
    const data = await readYaml(src)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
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
 * secretsBlob is the AES-256-GCM ciphertext the guard decrypts (SECRETS_ENCRYPTED) and
 * secretsKey is the raw key, written to the box's key file and mounted into the guard,
 * which deletes it after first use (see docs/guard-proxy.md).
 *
 * The sealed payload carries both the credentials and the box's internal CA key + cert, so
 * the guard can mint per-SNI leaf certs. The CA's public cert is also persisted at
 * <box>/.slopbox/ca/ca.crt for the (untrusted) agent to mount and trust.
 */
export async function seedDshHome(box, workdir, master) {
  await seedProfiles(box, master)
  const credentials = await readMasterCredentials(master)
  const ca = await ensureBoxCa(box)
  const {blob, key} = sealSecrets(JSON.stringify({credentials, ca}))
  await seedWorkspace(box, workdir)
  await writeSecretsKey(box, key)
  return {secretsBlob: blob, secretsKey: key, refs: credentials?.refs ?? {}}
}

// Writes the AES key the guard mounts and deletes-on-use (owner-only; never in .dsh).
async function writeSecretsKey(box, key) {
  const file = join(box, CONFIG_DIR, 'secrets.key')
  await mkdir(join(box, CONFIG_DIR), {recursive: true})
  await writeFile(file, `${key}\n`, {mode: 0o600})
}
