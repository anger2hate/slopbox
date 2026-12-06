import {existsSync} from 'node:fs'

import deepmerge from 'deepmerge'

import {readYaml} from '#runner/util/yaml.js'

/*
 * The raw on-disk read surface for a box's two config layers — the canonical root
 * `slopbox.yaml` (committed, shared base) and the hidden `.slopbox/config/local.yaml`
 * (machine-local overlay, wins on conflict) — plus the local-wins deep merge that combines
 * them. Schema validation is a resolver concern and lives in runner/resolvers/config.js —
 * this module only reads files and merges plain objects, never interprets them.
 *
 * Callers pass each config file's full path (a box fact: `box.host.root_config_path` and
 * `box.host.config_path`, or `rootConfigPath(box)` / `configPath(box)` from a resolver), so
 * this surface knows nothing about where the box's store lives — that knowledge belongs to
 * the box-facts object.
 *
 * The runner never writes config: every file that exists is human-authored (see
 * docs/config-layering.md). Read is `.yaml`-first with a `.yml` legacy fallback on both
 * paths (`slopbox.yml` / `local.yml`).
 */

// The legacy `.yml` sibling of a `.yaml` path (same directory, `.yml` extension).
function legacySibling(configFile) {
  return configFile.replace(/\.yaml$/, '.yml')
}

// Return the config path that exists: .yaml default, else legacy .yml sibling, else null.
export function existingConfigPath(configFile) {
  if (existsSync(configFile)) return configFile
  const legacy = legacySibling(configFile)
  return existsSync(legacy) ? legacy : null
}

/* Read a config by full path. Returns null only when neither the configured `.yaml` file nor
   its legacy `.yml` sibling exists. An existing file that cannot be read or parsed throws (the
   effective path and original cause are preserved, never the file contents), so a malformed or
   unreadable config can never silently relax to an absent one. */
export async function readConfig(configFile) {
  const effective = existingConfigPath(configFile)
  if (effective === null) return null
  try {
    const data = await readYaml(effective)
    return data === null || data === undefined ? {} : data
  } catch (err) {
    const wrapped = new Error(`failed to read config "${effective}": ${err.message}`)
    wrapped.cause = err
    throw wrapped
  }
}

/*
 * Read both config layers and report each as absent-or-present: `{store, root}` where each
 * is the parsed object, or `null` when the layer is absent (an existing but unreadable or
 * malformed file throws — see readConfig; validity is a resolver concern).
 */
export async function readConfigLayers(storeFile, rootFile) {
  // Read the two layers in parallel.
  const [store, root] = await Promise.all([readConfig(storeFile), readConfig(rootFile)])
  return {store, root}
}

/*
 * Generic deep merge: objects merge key-by-key; arrays and scalars replace wholesale
 * (mounts: from one file replaces, never concatenates); on any conflict the `overlay`
 * wins. An explicit `null` in the overlay clears the base value. `base`/`overlay` may
 * both be null: nulls merge as if they were absent. Returns a fresh object, never
 * mutating its inputs. Which layer is `base` vs `overlay` is the caller's call — the
 * layering contract is local-wins: `.slopbox/config/local.yaml` overlays `slopbox.yaml`.
 */
export function mergeConfigs(base, overlay) {
  return deepmerge(toObject(base), toObject(overlay), {
    // Lists replace wholesale — concatenation would collide on duplicate `agent` mount paths.
    arrayMerge: (_target, source) => source
  })
}

/* readConfigLayers → the effective config object, merging the local layer over the root base:
   `.slopbox/config/local.yaml` (machine-local) wins over `slopbox.yaml` (committed) on any
   conflict. The local layer is the overlay, the root file the base. */
export async function readMergedConfig(storeFile, rootFile) {
  const {store, root} = await readConfigLayers(storeFile, rootFile)
  return mergeConfigs(root, store)
}

// Coerce a layer that may be null/undefined to a plain object for deepmerge.
function toObject(layer) {
  if (layer === null || layer === undefined) return {}
  return layer
}