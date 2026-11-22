import {existsSync} from 'node:fs'

import {readYaml, writeYaml} from '#runner/util/yaml.js'

/*
 * The raw on-disk read/write surface for a box's `config.yaml`. Schema validation is a
 * resolver concern and lives in runners/resolvers/config.js — this module only reads and
 * writes the file, never interprets it.
 *
 * Callers pass the config file's full path (already computed as a box fact: `box.host.config_path`
 * from an action, or `configPath(box)` from a resolver), so this surface knows nothing about
 * where the box's store lives on disk — that knowledge belongs to the box-facts object.
 *
 * Read is `.yaml`-first with a `.yml` fallback (legacy files still load); write always emits
 * the `.yaml` default so a first `up` persists under the current name.
 */

// The legacy `config.yml` sibling of a `config.yaml` path (same directory, `.yml` extension).
function legacySibling(configFile) {
  return configFile.replace(/\.yaml$/, '.yml')
}

// Return the config path that exists: .yaml default, else legacy .yml sibling, else null.
export function existingConfigPath(configFile) {
  if (existsSync(configFile)) return configFile
  const legacy = legacySibling(configFile)
  return existsSync(legacy) ? legacy : null
}

// Read a config by full path; returns null when absent or unreadable, else an object.
export async function readConfig(configFile) {
  const effective = existingConfigPath(configFile)
  if (effective === null) return null
  try {
    const data = await readYaml(effective)
    return data === null || data === undefined ? {} : data
  } catch {
    return null
  }
}

// Writes a config.yaml by full path (creating the parent directory).
export async function writeConfig(configFile, data) {
  await writeYaml(configFile, data)
}

// Write a minimal config (resolved mode) only when none exists, so a first up never clobbers.
export async function ensureConfig(configFile, data) {
  if (existingConfigPath(configFile) !== null) return
  await writeConfig(configFile, data)
}
