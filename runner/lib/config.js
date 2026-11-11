import {existsSync} from 'node:fs'
import {join} from 'node:path'

import {readYaml, writeYaml} from '#runner/util/yaml.js'
import {configDir, CONFIG_FILE} from '#runner/util/layout.js'

/*
 * The raw on-disk read/write surface for a box's `config.yml`. Schema validation is a
 * resolver concern and lives in runners/resolvers/config.js — this module only reads and
 * writes the file, never interprets it.
 *
 * `box` may be either the resolved box-facts object (using `box.path`) or a plain path
 * string, so resolvers that already hold a raw path don't need the full facts object just
 * to read the file.
 */

// Reads <box>/.slopbox/config.yml. Returns null when absent, else an object.
export async function readConfig(box) {
  try {
    const data = await readYaml(join(configDir(box), CONFIG_FILE))
    return data === null || data === undefined ? {} : data
  } catch {
    return null
  }
}

export async function writeConfig(box, data) {
  await writeYaml(join(configDir(box), CONFIG_FILE), data)
}

// Writes a minimal `config.yml` (with the resolved mode) only when none exists yet, so a first `up` persists the auto-detected mode without ever clobbering an existing config.
export async function ensureConfig(box, data) {
  const file = join(configDir(box), CONFIG_FILE)
  if (existsSync(file)) return
  await writeConfig(box, data)
}
