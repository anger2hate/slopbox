import {execa} from 'execa'

import * as renderer from '#runner/util/renderer.js'

/*
 * Host-side "open this URL in the user's browser" transport. The agent container has no
 * browser (dsh is started with `--no-open`), so the open must happen on the host where
 * slopbox itself runs. This is a thin transport over the platform's opener binary — no
 * slopbox-specific meaning lives here, matching the other `runner/wrappers/*` modules.
 *
 * The opener callback is injectable so tests can assert the URL without forking a GUI
 * process; the default spawns the platform opener. Failures are best-effort: a failed
 * open never fails the command, it is narrated on stderr.
 */

/* Whether it is reasonable to auto-open: a human at a local interactive terminal. Piped
   stdout (scripts/CI), an SSH session, and non-TTY runs all suppress the popup. `--no-open`
   is checked by the caller before this is even consulted. */
export function shouldAutoOpen({tty = process.stdout.isTTY, env = process.env} = {}) {
  const remote = Boolean(env.SSH_TTY || env.SSH_CLIENT || env.SSH_CONNECTION)
  // Hidden debug escape in CI/headless: SLOPBOX_OPEN=1 forces an open regardless.
  if (env.SLOPBOX_OPEN === '1') return true
  if (env.SLOPBOX_OPEN === '0') return false
  return Boolean(tty) && !remote
}

// The platform opener and its argument shape (extended so tests can decrypt the call).
export function openCommand({platform = process.platform, env = process.env} = {}) {
  if (platform === 'darwin') return {command: 'open', args: []}
  if (platform === 'win32') {
    const cmd = env.COMSPEC || env.ComSpec || 'cmd'
    return {command: cmd, args: ['/c', 'start', '""']}
  }
  // Linux and the BSDs: xdg-open if present (fall through to it; spawn error is swallowed).
  return {command: 'xdg-open', args: []}
}

/*
 * Open `url` in the host browser. Best-effort: any failure (missing opener, headless, a
 * browser that refuses) resolves `false` and narrates a stderr hint; it never throws and
 * never fails the command. `openUrl` is overridable for tests.
 */
export async function openUrl(url, {opener = null} = {}) {
  const {command, args} = openCommand()
  const run = opener ?? (async (cmd, cmdArgs, u) => {
    await execa(cmd, [...cmdArgs, u], {stdio: 'ignore', reject: false})
  })
  try {
    const result = await run(command, args, url)
    if (result?.failed) throw new Error(result.shortMessage ?? result.message ?? 'browser opener failed')
    return true
  } catch {
    renderer.log.warn(`could not open a browser automatically; open this URL manually:\n  ${url}`)
    return false
  }
}

/*
 * npm-style interactive open: show "Press ENTER to open in the browser..." (behind the same
 * green spinner glyph the rest of the CLI uses) and wait for the user. ENTER opens; Esc or
 * Ctrl-D dismisses the prompt and skips the browser; Ctrl-C resolves an `interrupt` outcome
 * that the caller can use to abort its own run (raw mode has turned off signal generation, so
 * Ctrl-C arrives here as a byte rather than a SIGINT). After `idleMs` of no input the prompt
 * times out and skips the browser. `idleMs = 0` disables the idle timeout. Only an interactive
 * local stdin sees the prompt and the wait; a non-TTY stdin (script/CI/SSH) opens directly and
 * never blocks silently.
 */
export async function promptToOpen(
  url,
  {opener = null, stdin = process.stdin, idleMs = 15000, onInterrupt = null} = {}
) {
  if (!stdin.isTTY) return openUrl(url, {opener})

  const spinner = renderer.startSpinner('Press ENTER to open in the browser...')
  if (!spinner) return openUrl(url, {opener}) // silent/non-TTY stderr: don't wait unseen

  const outcome = await waitForDecision(stdin, idleMs)
  renderer.stopSpinner()
  if (outcome === 'interrupt') {
    onInterrupt?.()
    return false
  }
  if (outcome !== 'enter') return false
  return openUrl(url, {opener})
}

/* Resolve the prompt to 'enter' | 'cancel' | 'interrupt' | 'timeout'. Raw mode gives us each
   keystroke as a byte: ENTER (`\r`/`\n`) opens, Esc (`\x1b`) and Ctrl-D (`\x04`) cancel, and
   Ctrl-C (`\x03`) resolves `interrupt` (it can no longer arrive as SIGINT while raw mode is on).
   An idle timer caps the wait so the prompt can never hang a run. Raw mode is restored before
   resolving. */
async function waitForDecision(stdin, idleMs) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (outcome) => {
      if (settled) return
      settled = true
      clearTimeout(idleTimer)
      if (typeof stdin.setRawMode === 'function') stdin.setRawMode(false)
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.pause()
      resolve(outcome)
    }
    const onData = (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      if (/[\r\n]/.test(bytes)) finish('enter')
      else if (bytes.includes('\u001b')) finish('cancel')
      else if (bytes.includes('\u0004')) finish('cancel')
      else if (bytes.includes('\u0003')) finish('interrupt')
    }
    const onEnd = () => finish('cancel')
    const idleTimer = idleMs > 0 ? setTimeout(() => finish('timeout'), idleMs) : null

    if (typeof stdin.setRawMode === 'function') stdin.setRawMode(true)
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.resume()
  })
}
