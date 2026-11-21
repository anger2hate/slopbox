/*
 * Assembles `box.mounts` — the resolved per-mount records for the `mounts:` config list
 * (the extra, non-workdir mounts). The workdir is the fixed point and already resolved by
 * the config resolver (mode/read_only) + host resolver (workdir_path) + agent resolver
 * (workdir target), so it is not duplicated here — `box.mounts` is exactly the variable
 * part.
 *
 * Resolution is a pure leaf: it reads the validated `config.mounts` array and the box's
 * path facts, and returns frozen records. It never writes or provisions — materializing
 * a mount under `mounts/<name>/` is `up`'s (mutating) job via `lib/workdir.js`.
 *
 * Each extra-mount record (schema in types/config.js):
 *   agent         — the required absolute container path; also the mount's name.
 *   host          — the (already ~-expanded, existing) host source dir, or undefined
 *                   for a scratch mount.
 *   mode          — resolved: declared `mode` ?? auto-detect(host); undefined for scratch.
 *   read_only     — resolved: declared `read_only` ?? mode default; undefined for scratch.
 *   scratch       — true when no `host` (empty, writable, persistent store dir).
 *   store_path    — the host store dir the mount materializes under (mounts/<basename(agent)>/).
 */
import {homedir} from 'node:os'
import {basename, join} from 'node:path'

import {mountStorePath} from '#runner/resolvers/host.js'
import {containerWorkdir} from '#runner/resolvers/agent.js'
import {detectMode} from '#runner/resolvers/mode.js'
import {isDirectory} from '#runner/util/path.js'

// Expands a leading `~` in a config `host:` path to the current user's home directory.
// A relative (non-`~`) path fails the host-is-a-directory check below: it would resolve
// against an arbitrary cwd at provision time, so it is rejected up front.
export function expandHome(value) {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

// Resolves one declared mount into its frozen record. `boxPath` is the box root (raw path string) used for store-path derivation.
function resolveMount(boxPath, raw) {
  const agent = raw.agent
  const scratch = raw.host === undefined

  // A scratch mount has no host/source/dir-mode semantics — just a store dir (empty, writable, persistent).
  if (scratch) {
    return Object.freeze({
      agent,
      host: undefined,
      mode: undefined,
      read_only: undefined,
      scratch: true,
      store_path: mountStorePath(boxPath, agent)
    })
  }

  const host = expandHome(raw.host)
  if (!isDirectory(host)) {
    throw new Error(`slopbox: mount agent "${agent}": host path "${raw.host}" does not exist or is not a directory`)
  }

  const mode = raw.mode ?? detectMode(host)
  // mode default read-onlyness: dir → true, repo → false (matches the workdir default).
  const readOnly = raw.read_only ?? (mode === 'dir')

  return Object.freeze({
    agent,
    host,
    mode,
    read_only: readOnly,
    // Whether `mode` was *declared* on the mount (vs auto-detected) — the dir-mode gate's
    // declaration check keys off this, so an auto-detected `dir` mount still requires an
    // explicit `mode: dir`.
    mode_declared: raw.mode !== undefined,
    scratch: false,
    store_path: mountStorePath(boxPath, agent)
  })
}

/* Assembles `box.mounts` from the validated raw config. Fail-closed on the schema-level
   collisions the design mandates:
   - extra-mount `agent` paths must be unique and not collide with the workdir's derived
     agent path (`/<basename(box)>`)
   - the store-dir name for an agent (basename(agent)) must be unique and distinct from the
     workdir's `workdir/` store node, so distinct containers never share a store path.
   Returns an empty frozen array when no mounts are declared. */
export function resolveMounts(boxPath, raw) {
  const raws = Array.isArray(raw?.mounts) ? raw.mounts : []

  const workdirAgent = containerWorkdir(boxPath)
  const seenAgents = new Set([workdirAgent])
  const seenNames = new Set(['workdir'])

  const extras = raws.map((m) => {
    const record = resolveMount(boxPath, m)

    if (seenAgents.has(record.agent)) {
      throw new Error(
        `slopbox: duplicate mount agent "${record.agent}" — agent paths must be unique (and not collide with the workdir "${workdirAgent}")`
      )
    }
    seenAgents.add(record.agent)

    const name = basename(record.agent)
    if (seenNames.has(name)) {
      throw new Error(
        `slopbox: mount agent "${record.agent}" collides with store dir "mounts/${name}/" — store-dir names (basename(agent)) must be unique and not collide with the workdir`
      )
    }
    seenNames.add(name)

    return record
  })

  return Object.freeze(extras)
}