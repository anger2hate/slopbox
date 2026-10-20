import {spawn} from 'node:child_process'
import {existsSync, statSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {basename, join} from 'node:path'

import {readYaml, writeYaml} from '#runner/util/yaml.js'

export const CONFIG_DIR = '.slopbox'
export const CONFIG_FILE = 'config.yml'
export const CLONE_DIR = 'agent-repo'
export const MODES = ['dir', 'repo']

// The detection rule is literal (see README): a `.git` entry (directory or
// file, e.g. worktrees) directly inside the path means repo mode; anything
// else is dir mode. slopbox never walks up the tree.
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

// Reads <box>/.slopbox/config.yml. Returns null when the file does not
// exist, or an object (possibly empty) when it does.
export async function readConfig(box) {
  try {
    const data = await readYaml(configPath(box))
    return data === null || data === undefined ? {} : data
  } catch {
    return null
  }
}

// Resolves the effective mode for a box, persisting it when config.yml
// does not exist yet.
//
// Precedence: an explicit `mode` in <box>/.slopbox/config.yml wins (the
// requested mode is respected); otherwise the mode is auto-detected from
// the path. When config.yml is absent it is created with the detected
// mode; an existing config.yml is left untouched.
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

// The container WORKDIR for a box: the original directory's name, e.g.
// /Users/me/Code/my-new-repo → /my-new-repo. The box (or its clone) is
// mounted at this path, so the agent works in a path that matches the
// repo/directory name.
export function containerWorkdir(box) {
  return `/${basename(box) || 'slopbox'}`
}

export function repoClonePath(box) {
  return join(box, CONFIG_DIR, CLONE_DIR)
}

// The host path that gets mounted into the agent container at
// containerWorkdir(box): the box itself in dir mode, the agent clone in
// repo mode.
export function mountSource(box, mode) {
  return mode === 'repo' ? repoClonePath(box) : box
}

// Makes sure the agent clone exists for a repo-mode box and returns its
// path. The clone lives at <box>/.slopbox/agent-repo and persists across
// stop/start (it is git-ignored in the box), so a restarted agent resumes
// its previous work.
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
    const child = spawn('git', ['clone', src, dest], {stdio: 'inherit'})
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`git clone ${src} ${dest} exited with code ${code}`))
      }
    })
  })
}
