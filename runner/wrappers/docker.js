import {execFile, spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'

/* Thin transport over the `docker` CLI. Every function maps 1:1 to a docker (or docker
   compose) invocation; slopbox-specific meaning (service names, ports, project naming,
   log parsing) lives in runner/lib and is passed in as explicit arguments here. */

// All docker commands run from the repo root (the parent of runner/wrappers/).
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

// Run docker <args> from the repo root; capture resolves stdout, else streams.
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

// Expand an ordered compose-file list into -f args (empty = let compose pick its default).
function fileArgs(files) {
  return (files ?? []).flatMap((f) => ['-f', f])
}

/*
 * Non-compose `docker` transport for the auth setup flow: building the setup image and
 * running/inspecting a single detached container. Policy (names, labels, mounts, ports,
 * capabilities) lives in the caller; these are thin 1:1 arg shims like the compose ones above.
 */

// Build the setup image: `docker build -t <tag> -f <file> <context>` (cached every run).
export function build({tag, file, context, env = process.env} = {}) {
  return run(['build', '--tag', tag, '--file', file, context], {env})
}

// Run a detached --rm container; captures id; `args` is the run tail sans the rm/detach flags.
export function runDetached({args = [], env = process.env} = {}) {
  return run(['run', '--rm', '--detach', ...args], {capture: true, env})
}

// Latest logs of a named container as a string. No `--no-color` (plain `docker logs` lacks it).
export function containerLogs({name, env = process.env} = {}) {
  return run(['logs', name], {capture: true, env})
}

// Published host address of a named container's port (`docker port <name> <port>`).
export function publishedPort({name, port, env = process.env} = {}) {
  return run(['port', name, String(port)], {capture: true, env})
}

// Stop a named container with a bounded graceful timeout (`docker stop [-t N] <name>`).
// Captured: `docker stop` echoes the container name to stdout, which we do not want to leak.
export function stop({name, timeout, env = process.env} = {}) {
  const args = ['stop', ...(timeout == null ? [] : ['--timeout', String(timeout)]), name]
  return run(args, {capture: true, env})
}

// Remove a named container, force if still running (`docker rm -f <name>`); best-effort cleanup.
export function remove({name, env = process.env} = {}) {
  return run(['rm', '--force', name], {capture: true, env})
}

// Builds `docker compose -f <file...> [-p <project>] <args...>`.
function composeArgs(project, args, files) {
  const base = ['compose', ...fileArgs(files)]
  return project ? [...base, '-p', project, ...args] : [...base, ...args]
}

// Runs `docker compose -f <file...> [-p <project>] <args>`; `capture` resolves stdout.
function compose(project, args, {capture = false, env = process.env, files} = {}) {
  return run(composeArgs(project, args, files), {capture, env})
}

// Build + start the stack; --force-recreate re-mounts the fresh secrets/ dir each up.
export function up({files, project, env} = {}) {
  return compose(project, ['up', '-d', '--build', '--force-recreate'], {env, files})
}

// Stops and removes the stack.
export function down({files, project, env} = {}) {
  return compose(project, ['down'], {env, files})
}

// Is a service running? Compose failures (never-up stack) return false, mirroring hostPort.
export async function isRunning({files, project, service, env} = {}) {
  try {
    const out = await compose(project, ['ps', '-q', service], {capture: true, env, files})
    return out.length > 0
  } catch {
    return false
  }
}

// Returns the published host address (e.g. "127.0.0.1:52186") published on `service` for `port`.
export async function hostPort({files, project, service, port, env} = {}) {
  try {
    const out = await compose(project, ['port', service, String(port)], {capture: true, env, files})
    return out.split('\n').map((line) => line.trim()).find(Boolean) ?? null
  } catch {
    return null
  }
}

// Captures `service`'s logs and returns them as a string.
export async function logs({files, project, service, env} = {}) {
  return compose(project, ['logs', '--no-color', service], {capture: true, env, files})
}

// Follows `service`'s logs. Resolves with {code, signal} when the follow ends.
export function followLogs({files, project, service, env} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', composeArgs(project, ['logs', '-f', service], files), {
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
