import types from '#runner/types/index.js'

import {readConfigLayers, mergeConfigs} from '#runner/lib/config.js'
import {configPath, rootConfigPath, ROOT_CONFIG_FILE, CONFIG_DIR, CONFIG_FILE} from '#runner/resolvers/host.js'
import {resolveMode, modeOrigin} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'
import {warn} from '#runner/util/logger.js'

const {check} = types.use('config')

// Human-facing file labels for error/warn attribution.
const ROOT_LABEL = ROOT_CONFIG_FILE
const STORE_LABEL = `${CONFIG_DIR}/${CONFIG_FILE}`

/*
 * Reads and schema-validates the two config layers and their root-wins merge. Each present
 * layer is validated individually (file-attributed messages so a bad `.slopbox/config.yaml`
 * is told apart from a bad `slopbox.yaml`), then the merged result is re-checked. Returns
 * the merged config object (`{}` when neither layer exists). Throws (fail closed) on invalid
 * content in any layer.
 */
export async function readValidatedConfig(box) {
  const {store, root} = await readConfigLayers(configPath(box), rootConfigPath(box))
  return validateConfigLayers(store, root)
}

// Validate both layers (file-attributed) and the merged result; returns the merged config.
function validateConfigLayers(store, root) {
  if (store !== null) validateConfig(store, STORE_LABEL)
  if (root !== null) validateConfig(root, ROOT_LABEL)

  const merged = mergeConfigs(store, root)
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
 * values, tell the human which keys diverge and the winning (root) values, so a silent
 * root-wins override is never invisible. `warn` prints during `up`/`status`.
 */
function warnConflicts(store, root) {
  if (store === null || root === null) return
  const diverging = divergingPaths(store, root)
  if (diverging.length === 0) return

  const lines = diverging.map((path) => `  ${path}: ${describeValue(pick(root, path))}`)
  warn(`slopbox: ${ROOT_LABEL} overrides ${STORE_LABEL} on ${diverging.length} key(s):\n${lines.join('\n')}`)
}

/*
 * Assembles `box.config` — the validated merged config object (surfaced as `box.config.raw`)
 * and facts derived *from* it. `configExists` is surfaced here so the orchestrator can pass
 * it to the `status` resolver without the two crossing concerns.
 */
export async function resolveConfig(base, {mode: flag} = {}) {
  const {store, root} = await readConfigLayers(configPath(base.path), rootConfigPath(base.path))
  const configExists = store !== null || root !== null
  const config = configExists ? validateConfigLayers(store, root) : null
  const mode = await resolveMode(base.path, {flag})
  const modeOriginLabel = modeOrigin({flag, store, root})
  const apiProxy = await resolveApiProxy(base.path)
  return {mode, modeOrigin: modeOriginLabel, config, configExists, apiProxy}
}

// The dot-path leaves where both layers define the path but disagree on the resolved value.
function divergingPaths(store, root, path = '') {
  if (store === null || root === null) return []
  if (isObject(store) && isObject(root)) {
    const out = []
    for (const key of new Set([...Object.keys(store), ...Object.keys(root)])) {
      out.push(...divergingPaths(store[key], root[key], path ? `${path}.${key}` : key))
    }
    return out
  }
  return isDeepEqual(store, root) ? [] : [path || '<root>']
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

function isDeepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}