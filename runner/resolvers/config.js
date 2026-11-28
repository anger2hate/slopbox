import {isDeepStrictEqual} from 'node:util'

import types from '#runner/types/index.js'

import {readConfigLayers, mergeConfigs} from '#runner/lib/config.js'
import {configPath, rootConfigPath, ROOT_CONFIG_FILE, CONFIG_DIR, LOCAL_CONFIG_DIR, CONFIG_FILE} from '#runner/resolvers/host.js'
import {resolveModeFacts, modeOrigin} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'
import {warn} from '#runner/util/logger.js'

const {check} = types.use('config')

// Human-facing file labels for error/warn attribution.
const ROOT_LABEL = ROOT_CONFIG_FILE
const STORE_LABEL = `${CONFIG_DIR}/${LOCAL_CONFIG_DIR}/${CONFIG_FILE}`

/*
 * Schema-validates the two config layers and their local-wins merge. Each present layer is
 * validated individually (file-attributed messages so a bad `.slopbox/config/local.yaml` is
 * told apart from a bad `slopbox.yaml`), then the merged result is re-checked. Fail closed on
 * invalid content in any layer.
 */

// Validate both layers (file-attributed) and the merged result; returns the merged config.
function validateConfigLayers(store, root) {
  if (store !== null) validateConfig(store, STORE_LABEL)
  if (root !== null) validateConfig(root, ROOT_LABEL)

  const merged = mergeConfigs(root, store)
  validateConfig(merged, 'merged config')

  warnConflicts(store, root)

  return merged
}

// Validate one config object (migration rejections + schema) with a file-attributed message.
function validateConfig(config, label) {
  // Reject the old top-level `mode`/`mount` keys with a specific migration error.
  if ('mode' in config) {
    throw new TypeError(`top-level "mode" moved to "workdir.mode" (in ${label})`)
  }
  if ('mount' in config) {
    throw new TypeError(`top-level "mount" removed — use "workdir.mode" and "mounts" instead (in ${label})`)
  }
  if ('guard' in config) {
    throw new TypeError(`"guard.api_proxy" flattened to top-level "api_proxy" — drop the "guard" wrapper (in ${label})`)
  }

  // Scratch mounts set `agent` only; `mode`/`read_only` are invalid — the schema can't express it.
  for (const mount of Array.isArray(config.mounts) ? config.mounts : []) {
    if (mount.host !== undefined) continue
    const invalid = ['mode', 'read_only'].filter((key) => key in mount)
    if (invalid.length > 0) {
      throw new TypeError(
        `scratch mount sets agent only — remove ${invalid.map((key) => `"${key}"`).join(', ')} (in ${label})`
      )
    }
  }

  check('config-file', config, {message: `invalid ${label}`})
}

/*
 * Emit the principle-5 conflict warning: when both layers set the same key path to different
 * values, tell the human which keys diverge and the winning (store) values, so a silent
 * local-wins override is never invisible. `warn` prints during `up`/`status`.
 */
function warnConflicts(store, root) {
  if (store === null || root === null) return
  const diverging = divergingPaths(store, root)
  if (diverging.length === 0) return

  const lines = diverging.map((path) => `  ${path}: ${describeValue(pick(store, path))}`)
  warn(`slopbox: ${STORE_LABEL} overrides ${ROOT_LABEL} on ${diverging.length} key(s):\n${lines.join('\n')}`)
}

/*
 * Assembles `box.config` — the validated merged config object (surfaced as `box.config.raw`)
 * and facts derived *from* it. `configExists` is surfaced here so the orchestrator can pass
 * it to the `status` resolver without the two crossing concerns.
 */
export async function resolveConfig(base, {mode: flag, detectedMode} = {}) {
  const {store, root} = await readConfigLayers(configPath(base.path), rootConfigPath(base.path))
  const configLayers = {store: store !== null, root: root !== null}
  const configExists = configLayers.store || configLayers.root
  const config = configExists ? validateConfigLayers(store, root) : null
  const {mode, declared} = resolveModeFacts({flag, store, root, detectedMode})
  const modeOriginLabel = modeOrigin({flag, store, root})
  const apiProxy = await resolveApiProxy(base.path)
  return {mode, modeDeclared: declared, modeOrigin: modeOriginLabel, config, configExists, configLayers, apiProxy}
}

/* The dot-path leaves where both layers define the path but disagree on the resolved value.
   Keys present in only one layer are additions, not overrides; explicit nulls still count
   when both layers define the key, since null clears the base layer's value. The store
   (local) layer is the overlay, so a diverging path resolves to the store value. */
function divergingPaths(store, root, path = '') {
  if (isObject(store) && isObject(root)) {
    const out = []
    for (const key of Object.keys(store)) {
      if (!Object.prototype.hasOwnProperty.call(root, key)) continue
      out.push(...divergingPaths(store[key], root[key], path ? `${path}.${key}` : key))
    }
    return out
  }
  return isDeepStrictEqual(store, root) ? [] : [path || '<root>']
}

// The value at a dot path (undefined when absent).
function pick(obj, path) {
  return path.split('.').reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), obj)
}

function describeValue(value) {
  if (isObject(value) || Array.isArray(value)) return JSON.stringify(value)
  return String(value)
}

// Whether `value` is a plain object (deep-merge recursion target).
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
