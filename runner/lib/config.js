import {existsSync} from 'node:fs'

import {readYaml, writeYaml} from '#runner/util/yaml.js'

/*
 * The raw on-disk read/write surface for a box's `config.yml`. Schema validation is a
 * resolver concern and lives in runners/resolvers/config.js — this module only reads and
 * writes the file, never interprets it.
 *
 * Callers pass the config file's full path (already computed as a box fact: `box.host.config_path`
 * from an action, or `configPath(box)` from a resolver), so this surface knows nothing about
 * where the box's state lives on disk — that knowledge belongs to the box-facts object.
 */

// Reads a config.yml by full path. Returns null when absent, else an object ({ } when empty).
export async function readConfig(configFile) {
  try {
    const data = await readYaml(configFile)
    return data === null || data === undefined ? {} : data
  } catch {
    return null
  }
}

// Writes a config.yml by full path (creating the parent directory).
export async function writeConfig(configFile, data) {
  await writeYaml(configFile, data)
}

// Writes a minimal `config.yml` (with the resolved mode) only when none exists yet, so a first `up` persists the auto-detected mode without ever clobbering an existing config.
export async function ensureConfig(configFile, data) {
  if (existsSync(configFile)) return
  await writeConfig(configFile, data)
}
