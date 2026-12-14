import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {execa} from 'execa'

import {log, redact} from '#runner/util/renderer.js'
import {createBoundedBuffer, createLineBuffer} from '#runner/util/subprocess.js'

/* Thin transport over the `docker` CLI via Execa (spec §3.1). Every function maps 1:1 to a
   docker (or docker compose) invocation; slopbox-specific meaning (service names, ports,
   project naming, log parsing) lives in runner/lib and is passed in as explicit arguments here.

   Internal operations capture stdout and retain a bounded stderr tail for diagnostics; they do
   not parse unstable human progress output. At verbosity ≥ 1, child diagnostics are forwarded
   to stderr with a stable `docker:` prefix via the renderer. The former inherit-for-convenience
   streaming is removed. */

// All docker commands run from the repo root (the parent of runner/wrappers/).
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

// The bounded tail retained for structured failures (never an unbounded stream).
const TAIL_MAX = 4000

/* Run docker <args> from the repo root. `capture` resolves trimmed stdout, else resolves
   undefined once the streaming child exits (stdout is consumed into a bounded buffer). On
   failure, rejects with a structured error preserving the exit code/signal and a short
   redacted stderr tail. */
async function run(args, {capture = true, env = process.env, onOutput} = {}) {
  let stdoutBuf = capture ? '' : createBoundedBuffer(TAIL_MAX)
  const stderrTail = createBoundedBuffer(TAIL_MAX)
  const childLines = createLineBuffer((line) => {
    log.child('docker', line)
    onOutput?.(line)
  })

  const subprocess = execa('docker', args, {
    cwd: repoRoot,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    buffer: false,
    reject: false,
    stripFinalNewline: false
  })

  subprocess.stdout.on('data', (chunk) => {
    if (capture) stdoutBuf += chunk.toString()
    else stdoutBuf.write(chunk)
    childLines.write(chunk)
  })
  subprocess.stderr.on('data', (chunk) => {
    stderrTail.write(chunk)
    childLines.write(chunk)
  })

  const result = await subprocess
  childLines.end()

  if (result.failed) {
    throw failureError(args, result, stderrTail.value)
  }
  return capture ? stdoutBuf.trim() : undefined
}

// Build a redacted, greppable failure from the exit code/signal and the bounded tail.
function failureError(args, result, tail) {
  const detail = redact(String(tail).trim())
  const base = `docker ${args.join(' ')} failed`
  if (result.signal) return new Error(`${base}: terminated by ${result.signal}`)
  return new Error(detail ? `${base}:\n${detail}` : base)
}

// Expand an ordered compose-file list into -f args (empty = let compose pick its default).
function fileArgs(files) {
  return (files ?? []).flatMap((f) => ['-f', f])
}

/*
 * Non-compose `docker` transport for the auth setup flow: building the setup image and
 * running/inspecting a single detached container. Policy (names, labels, mounts, ports,
 * capabilities) lives in the caller; these are thin 1:1 arg shims like the compose ones below.
 */

// Build the setup image: `docker build -t <tag> -f <file> <context>` (cached every run).
export function build({tag, file, context, env = process.env, onOutput} = {}) {
  return run(['build', '--tag', tag, '--file', file, context], {capture: false, env, onOutput})
}

// Run a detached --rm container; captures id; `args` is the run tail sans the rm/detach flags.
export function runDetached({args = [], env = process.env, onOutput} = {}) {
  return run(['run', '--rm', '--detach', ...args], {capture: true, env, onOutput})
}

// Latest logs of a named container as a string. No `--no-color` (plain `docker logs` lacks it).
export function containerLogs({name, env = process.env} = {}) {
  return run(['logs', name], {capture: true, env})
}

// Published host address of a named container's port (`docker port <name> <port>`).
export function publishedPort({name, port, env = process.env} = {}) {
  return run(['port', name, String(port)], {capture: true, env})
}

// Stop a named container with a bounded graceful timeout; captured (name echo not leaked).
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
function compose(project, args, {capture = false, env = process.env, files, onOutput} = {}) {
  return run(composeArgs(project, args, files), {capture, env, onOutput})
}

// Build + start the stack (--force-recreate re-mounts secrets/). `onOutput` sees each child line.
export function up({files, project, env, onOutput} = {}) {
  return compose(project, ['up', '-d', '--build', '--force-recreate'], {capture: false, env, files, onOutput})
}

// Stops and removes the stack.
export function down({files, project, env, onOutput} = {}) {
  return compose(project, ['down'], {capture: false, env, files, onOutput})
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

/* Follows `service`'s logs (spec §3.2: `up --logs`). Forwards each line to stderr with a
   `docker:` prefix via the renderer; verbosity is not additionally required. Output is NOT
   redacted (explicitly requested and may expose secrets). Resolves {code, signal}. */
export function followLogs({files, project, service, env} = {}) {
  const lines = createLineBuffer((line) => log.follow('docker', line))
  const subprocess = execa('docker', composeArgs(project, ['logs', '-f', service], files), {
    cwd: repoRoot,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    buffer: false,
    reject: false,
    stripFinalNewline: false
  })
  subprocess.stdout.on('data', (chunk) => lines.write(chunk))
  subprocess.stderr.on('data', (chunk) => lines.write(chunk))
  return subprocess.then((result) => {
    lines.end()
    return {code: result.signal ? null : (result.exitCode ?? 1), signal: result.signal ?? null}
  })
}

/* Byte-exact docker passthrough (`slopbox shell` / `slopbox logs`): run the docker CLI with
   inherited stdio and resolve {code, signal}, never capturing, prefixing, or reclassifying
   output — mirroring `runGitPassThrough` (spec §1 of the shell spec). A spawn `error`
   (docker binary missing) rejects. */
function passthrough(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, {cwd: repoRoot, env, stdio: 'inherit'})
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({code: signal ? null : (code ?? 1), signal: signal ?? null})
    })
  })
}

/* `docker compose exec <service> <shell>` — interactive, inherited stdio (spec shell §4).
   `envPairs` are `KEY=VALUE` entries passed to the container via `-e` (e.g. the prompt framing
   that lets the service's `.bashrc` render `service@project cwd`). */
export function exec({files, project, service, command = 'bash', env = process.env, envPairs = []} = {}) {
  const args = ['exec', ...envPairs.flatMap((pair) => ['-e', pair]), service, command]
  return passthrough(composeArgs(project, args, files), env)
}

// `docker compose logs [--follow] <service>` — one-shot by default, streams on `follow`.
export function logsPassthrough({files, project, service, follow = false, env = process.env} = {}) {
  const args = follow ? ['logs', '--follow', service] : ['logs', service]
  return passthrough(composeArgs(project, args, files), env)
}

// Lists compose projects via `docker compose ls --format json`. `all` includes stopped projects.
export async function composeLs({all = false, env = process.env} = {}) {
  const args = ['compose', 'ls', '--format', 'json', ...(all ? ['--all'] : [])]
  const out = String(await run(args, {capture: true, env})).trim()
  if (!out) return []
  return JSON.parse(out)
}

// Is an exact network name present? `docker network inspect` errors when the network is gone.
export async function networkExists({name, env = process.env} = {}) {
  try {
    await run(['network', 'inspect', name], {capture: true, env})
    return true
  } catch {
    return false
  }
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
