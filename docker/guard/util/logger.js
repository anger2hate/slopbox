/*
 * Appends JSON Lines to a host-persistent file under GUARD_LOG_DIR and mirrors to stdout.
 */

import {mkdirSync, appendFileSync, openSync} from 'node:fs'
import {join} from 'node:path'

// Where the box's logs directory is mounted inside the guard (see compose.yaml).
export const GUARD_LOG_DIR = process.env.GUARD_LOG_DIR || '/usr/local/guard/logs'

// One writer per stream so we don't re-stat/re-open on every line; re-opening across process restarts is not needed (guard runs a single process per stream today).
const writers = new Map()

function sink(stream) {
  if (!writers.has(stream)) {
    mkdirSync(GUARD_LOG_DIR, {recursive: true})
    const path = join(GUARD_LOG_DIR, `${stream}.log`)
    // O_APPEND so concurrent/open writers never interleave; create if missing.
    const fd = openSync(path, 'a')
    writers.set(stream, {fd, path})
  }
  return writers.get(stream)
}

// Appends one line (JSON-encoded) to `stream`.log and mirrors it to stdout.
export function emit(stream, fields) {
  const line = JSON.stringify({ts: new Date().toISOString(), ...fields})
  try {
    const {fd} = sink(stream)
    appendFileSync(fd, line + '\n')
  } catch (err) {
    // Never let logging break the service; report to stderr and move on.
    console.error(JSON.stringify({event: 'log-error', stream, message: err.message}))
  }
  console.log(line)
}
