
import types from '#runner/types/index.js'

import {readConfig} from '#runner/config.js'

const {check} = types.use('config')

// Reads <box>/.slopbox/config.yml and schema-validates it: {} when absent/empty, else the defaults-filled config — or throws (fail closed) on an invalid config.yml.
export async function readValidatedConfig(boxPath) {
  const config = await readConfig(boxPath)
  if (config === null || config === undefined) return {}

  check('config-file', config, {message: 'invalid .slopbox/config.yml'})
  return config
}
