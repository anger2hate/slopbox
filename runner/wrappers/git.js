import {execFile, spawn} from 'node:child_process'

import {out} from '#runner/util/logger.js'

// Clone src into dest via git clone; resolves on clean exit and logs the clone.
export function clone(src, dest) {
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

/* `slopbox git <args...>` passthrough: run the user's git with cwd set to the box workdir,
   inheriting stdio and resolving with git's own exit code (not an aggregate or deduced one).
   A spawn `error` (git binary missing) rejects; a non-zero git exit is surfaced as the exit
   code directly so the CLI exits with git's status. */
export function runGitPassThrough({cwd, args}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {cwd, stdio: 'inherit'})
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({code: signal ? null : (code ?? 1), signal: signal ?? null})
    })
  })
}

// Read `remote.<name>.url` from a repo's config; null when absent (or not a repo).
export function gitRemoteUrl(repoPath, name) {
  return new Promise((resolve) => {
    execFile('git', ['config', '--get', `remote.${name}.url`], {cwd: repoPath}, (err, stdout) => {
      if (err) return resolve(null)
      resolve(String(stdout).trim())
    })
  })
}

// Run a `git remote ...` subcommand in the host repo (used by the agent-remote wiring).
export function gitRemoteCommand(repoPath, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['remote', ...args], {cwd: repoPath}, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim()))
      resolve(String(stdout).trim())
    })
  })
}
