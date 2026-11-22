import types from '#runner/types/index.js'

import {existingConfigPath, readConfig} from '#runner/lib/config.js'
import {configPath} from '#runner/resolvers/host.js'
import {resolveMode} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'

const {check} = types.use('config')

// Reads and schema-validates config.yaml: {} when absent; throws (fail closed) on invalid yaml.
export async function readValidatedConfig(box) {
  const config = await readConfig(configPath(box))
  if (config === null || config === undefined) return {}

  // Reject the old top-level `mode`/`mount` keys with a specific migration error.
  if ('mode' in config) {
    throw new TypeError('top-level "mode" moved to "workdir.mode"')
  }
  if ('mount' in config) {
    throw new TypeError('top-level "mount" removed — use "workdir.mode" and "mounts" instead')
  }
  if ('guard' in config) {
    throw new TypeError('"guard.api_proxy" flattened to top-level "api_proxy" — drop the "guard" wrapper')
  }

  // Scratch mounts set `agent` only; `mode`/`read_only` are invalid — the schema can't express it.
  for (const mount of Array.isArray(config.mounts) ? config.mounts : []) {
    if (mount.host !== undefined) continue
    const invalid = ['mode', 'read_only'].filter((key) => key in mount)
    if (invalid.length > 0) {
      throw new TypeError(
        `scratch mount sets agent only — remove ${invalid.map((key) => `"${key}"`).join(', ')}`
      )
    }
  }

  check('config-file', config, {message: 'invalid .slopbox/config.yaml'})
  return config
}

/*
 * Assembles `box.config` — the validated config object (surfaced as `box.config.raw`)
 * and facts derived *from* it (the config data, not path or status facts). `configExists`
 * is surfaced here so the
 * orchestrator can pass it to the `status` resolver without the two crossing concerns.
 */
export async function resolveConfig(base, {mode: flag} = {}) {
  const mode = await resolveMode(base.path, {flag})
  const configExists = existingConfigPath(configPath(base.path)) !== null
  const config = configExists ? await readValidatedConfig(base.path) : null
  const apiProxy = await resolveApiProxy(base.path)
  return {mode, config, configExists, apiProxy}
}
