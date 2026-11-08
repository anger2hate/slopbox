import {logs} from '#runner/wrappers/docker.js'
import {SERVICE} from '#runner/lib/box.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Pulls the token out of dsh's URL line (e.g. "…/?token=abc_123-XYZ"); the most recent, or null.
export function extractToken(rawLogs) {
  const urlLines = String(rawLogs ?? '').split('\n').filter((line) => line.includes('dsh web:'))
  if (urlLines.length === 0) return null
  const match = urlLines.at(-1).match(/token=([A-Za-z0-9_-]+)/)
  return match ? match[1] : null
}

// Polls the agent logs for dsh's URL token (up to ~90s). Returns the token, or null on deadline.
export async function waitForToken({file, project, env, timeoutMs = 90000, intervalMs = 500, readLogs} = {}) {
  const poll = readLogs ?? (async () => logs({file, project, service: SERVICE, env}))
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let token = null
    try {
      token = extractToken(await poll())
    } catch {
      // The container may not be producing logs yet; retry.
    }
    if (token !== null) return token
    if (Date.now() >= deadline) return null
    await sleep(intervalMs)
  }
}
