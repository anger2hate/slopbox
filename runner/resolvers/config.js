import types from '#runner/types/index.js'

import {existingConfigPath, readConfig} from '#runner/lib/config.js'
import {configPath} from '#runner/resolvers/host.js'
import {resolveMode} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'

const {check} = types.use('config')

// Reads <box>/.slopbox/config.yaml and schema-validates it: {} when absent/empty, else the defaults-filled config — or throws (fail closed) on an invalid config.yaml.
export async function readValidatedConfig(box) {
  const config = await readConfig(configPath(box))
  if (config === null || config === undefined) return {}

  // Clean pre-release break: reject the old top-level `mode`/`mount` keys with a specific migration error.
  if ('mode' in config) {
    throw new TypeError('top-level "mode" moved to "workdir.mode"')
  }
  if ('mount' in config) {
    throw new TypeError('top-level "mount" removed — use "workdir.mode" and "mounts" instead')
  }

  // A scratch mount (no `host`) sets `agent` only — `mode`/`read_only` are meaningless and a validation error (the JSON schema can't express this conditional, so it lives here next to the migration errors).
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
 * and facts derived *from* it (the config data, not path or state facts). `configExists`
 * is surfaced here so the
 * orchestrator can pass it to the `state` resolver without the two crossing concerns.
 */
export async function resolveConfig(base, {mode: flag} = {}) {
  const mode = await resolveMode(base.path, {flag})
  const configExists = existingConfigPath(configPath(base.path)) !== null
  const config = configExists ? await readValidatedConfig(base.path) : null
  const apiProxy = await resolveApiProxy(base.path)
  return {mode, config, configExists, apiProxy}
}
