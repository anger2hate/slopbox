import {existsSync} from 'node:fs'

import types from '#runner/types/index.js'

import {readConfig} from '#runner/lib/config.js'
import {configPath} from '#runner/resolvers/layout.js'
import {resolveMode} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'

const {check} = types.use('config')

// Reads <box>/.slopbox/config.yml and schema-validates it: {} when absent/empty, else the defaults-filled config — or throws (fail closed) on an invalid config.yml.
export async function readValidatedConfig(box) {
  const config = await readConfig(configPath(box))
  if (config === null || config === undefined) return {}

  check('config-file', config, {message: 'invalid .slopbox/config.yml'})
  return config
}

/*
 * Assembles `box.config` — the validated config object and facts derived *from* it
 * (the config data, not path or state facts). `configExists` is surfaced here so the
 * orchestrator can pass it to the `state` resolver without the two crossing concerns.
 */
export async function resolveConfig(base) {
  const mode = await resolveMode(base.path)
  const configExists = existsSync(configPath(base.path))
  const config = configExists ? await readValidatedConfig(base.path) : null
  const apiProxy = await resolveApiProxy(base.path)
  return {mode, config, configExists, apiProxy}
}
