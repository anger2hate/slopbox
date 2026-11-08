import {join} from 'node:path'

import {readYaml, writeYaml} from '#runner/util/yaml.js'

/*
 * The box's on-disk state lives at <box>/.slopbox/. This module owns the layout
 * constants and the config.yml read/write surface; mode detection/resolution and the
 * git-clone side effect live elsewhere (see mode.js and actions/clone.js).
 */

export const CONFIG_DIR = '.slopbox'
export const CONFIG_FILE = 'config.yml'
export const CLONE_DIR = 'agent-repo'

export function configPath(box) {
  return join(box, CONFIG_DIR, CONFIG_FILE)
}

// Reads <box>/.slopbox/config.yml. Returns null when absent, else an object.
export async function readConfig(box) {
  try {
    const data = await readYaml(configPath(box))
    return data === null || data === undefined ? {} : data
  } catch {
    return null
  }
}

export async function writeConfig(box, data) {
  await writeYaml(configPath(box), data)
}

// The agent clone lives at <box>/.slopbox/agent-repo (repo mode only).
export function repoClonePath(box) {
  return join(box, CONFIG_DIR, CLONE_DIR)
}
