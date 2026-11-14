import {execFile, spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'

/* Thin transport over the `docker` CLI. Every function maps 1:1 to a docker (or docker
   compose) invocation; slopbox-specific meaning (service names, ports, project naming,
   log parsing) lives in runner/lib and is passed in as explicit arguments here. */

// All docker commands run from the repo root (the parent of runner/wrappers/).
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

// Runs `docker <args>` from the repo root; with `capture` resolves stdout, else streams and resolves undefined.
function run(args, {capture = false, env = process.env} = {}) {
  const opts = {cwd: repoRoot, env, stdio: capture ? 'pipe' : 'inherit'}

  if (capture) {
    return new Promise((resolve, reject) => {
      execFile('docker', args, opts, (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr).trim()
          const base = `docker ${args.join(' ')} failed`
          reject(new Error(detail ? `${base}:\n${detail}` : base))
          return
        }
        resolve(String(stdout).trim())
      })
    })
  }

  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, opts)
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve(signal)
      } else {
        reject(new Error(`docker ${args.join(' ')} exited with code ${code}`))
      }
    })
  })
}

// Expands a compose-file selector into `-f <file>` args: accepts a single `file` or an ordered `files` array (base → override). Empty means "let compose discover its default file".
function fileArgs(file, files) {
  const list = files ?? (file ? [file] : [])
  return list.flatMap((f) => ['-f', f])
}

// Builds `docker compose -f <file...> [-p <project>] <args...>`.
function composeArgs(file, project, args, files) {
  const base = ['compose', ...fileArgs(file, files)]
  return project ? [...base, '-p', project, ...args] : [...base, ...args]
}

// Runs `docker compose -f <file...> [-p <project>] <args>`; `capture` resolves stdout.
function compose(file, project, args, {capture = false, env = process.env, files} = {}) {
  return run(composeArgs(file, project, args, files), {capture, env})
}

// Builds + starts the stack; --force-recreate re-mounts the fresh secrets.key and SECRETS_ENCRYPTED every up (a kept container would keep its stale bind mount/env after the guard's delete-on-use unlinked the key).
export function up({file, files, project, env} = {}) {
  return compose(file, project, ['up', '-d', '--build', '--force-recreate'], {env, files})
}

// Stops and removes the stack.
export function down({file, files, project, env} = {}) {
  return compose(file, project, ['down'], {env, files})
}

// Returns true if `service` has a running container. A compose failure (e.g. "no such service" for a stack that was never brought up) means "not running", so it returns false rather than throwing — mirroring hostPort's null-on-failure.
export async function isRunning({file, files, project, service, env} = {}) {
  try {
    const out = await compose(file, project, ['ps', '-q', service], {capture: true, env, files})
    return out.length > 0
  } catch {
    return false
  }
}

// Returns the published host address (e.g. "127.0.0.1:52186") published on `service` for `port`.
export async function hostPort({file, files, project, service, port, env} = {}) {
  try {
    const out = await compose(file, project, ['port', service, String(port)], {capture: true, env, files})
    return out.split('\n').map((line) => line.trim()).find(Boolean) ?? null
  } catch {
    return null
  }
}

// Captures `service`'s logs and returns them as a string.
export async function logs({file, files, project, service, env} = {}) {
  return compose(file, project, ['logs', '--no-color', service], {capture: true, env, files})
}

// Follows `service`'s logs. Resolves with {code, signal} when the follow ends.
export function followLogs({file, files, project, service, env} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', composeArgs(file, project, ['logs', '-f', service], files), {
      cwd: repoRoot,
      env,
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({code, signal}))
  })
}

// Lists compose projects via `docker compose ls --format json`. `all` includes stopped projects.
export async function composeLs({all = false, env = process.env} = {}) {
  const args = ['compose', 'ls', '--format', 'json', ...(all ? ['--all'] : [])]
  const out = String(await run(args, {capture: true, env})).trim()
  if (!out) return []
  return JSON.parse(out)
}

// Lists container ids via `docker ps`; `quiet` returns ids only.
export async function ps({filter, all = false, quiet = false, env = process.env} = {}) {
  const args = ['ps', ...(all ? ['-a'] : []), ...(quiet ? ['-q'] : []), ...(filter ? ['--filter', filter] : [])]
  return run(args, {capture: true, env})
}

// Runs `docker inspect <ids...>` and returns raw JSON.
export async function inspect({ids, env = process.env} = {}) {
  return run(['inspect', ...ids], {capture: true, env})
}

// Runs `docker stats --no-stream --format '{{json .}}' <ids...>` and returns raw lines.
export async function stats({ids, env = process.env} = {}) {
  return run(['stats', '--no-stream', '--format', '{{json .}}', ...ids], {capture: true, env})
}
