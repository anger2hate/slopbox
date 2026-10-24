import {spawn} from 'node:child_process'
import {existsSync, statSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {basename, join} from 'node:path'

import {readYaml, writeYaml} from '#runner/util/yaml.js'
import {out} from '#runner/util/logger.js'

export const CONFIG_DIR = '.slopbox'
export const CONFIG_FILE = 'config.yml'
export const CLONE_DIR = 'agent-repo'
export const MODES = ['dir', 'repo']

// The detection rule is literal: a `.git` entry directly in the path means repo mode; slopbox never walks up.
export function detectMode(box) {
  try {
    statSync(join(box, '.git'))
    return 'repo'
  } catch {
    return 'dir'
  }
}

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

// Resolves the effective mode, persisting it when config.yml is missing. An explicit `mode` wins; otherwise auto-detect.
export async function resolveMode(box) {
  const exists = existsSync(configPath(box))
  const config = exists ? await readConfig(box) : null
  const requested = config?.mode

  if (typeof requested === 'string' && MODES.includes(requested)) {
    return requested
  }

  if (typeof requested === 'string' && exists) {
    console.warn(`slopbox: unknown mode "${requested}" in ${configPath(box)}; auto-detecting instead`)
  }

  const mode = detectMode(box)

  if (!exists) {
    await mkdir(join(box, CONFIG_DIR), {recursive: true})
    await writeYaml(configPath(box), {mode})
  }

  return mode
}

// The container WORKDIR: the box's directory name, rooted at /.
export function containerWorkdir(box) {
  return `/${basename(box) || 'slopbox'}`
}

export function repoClonePath(box) {
  return join(box, CONFIG_DIR, CLONE_DIR)
}

// The host path mounted at containerWorkdir(box): the box in dir mode, the clone in repo mode.
export function mountSource(box, mode) {
  return mode === 'repo' ? repoClonePath(box) : box
}

// Ensures the agent clone exists for a repo-mode box and returns its path; it persists across restart.
export async function ensureRepoClone(box) {
  const clone = repoClonePath(box)
  if (existsSync(join(clone, '.git'))) return clone
  if (existsSync(clone)) {
    throw new Error(
      `${clone} exists but is not a git clone. Remove it and re-run slopbox start.`
    )
  }

  await gitClone(box, clone)
  return clone
}

function gitClone(src, dest) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['clone', src, dest])
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        out(`cloned agent repo to ${dest}`)
        resolve()
      } else {
        reject(new Error(`git clone ${src} ${dest} exited with code ${code}${stderr ? `:\n${stderr.trim()}` : ''}`))
      }
    })
  })
}
