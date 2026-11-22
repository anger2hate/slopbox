/*
 * In-container path resolution for a secret's `agent.path` target. The agent is the actor that
 * resolves container paths (the manifest that names them is generated host-side), so `~`, cwd
 * and absolute paths are all pinned down here in one leaf module.
 */

import {homedir} from 'node:os'
import {join, resolve} from 'node:path'

// Resolve agent.path: expand ~ to home, keep absolute paths, resolve the rest against cwd.
export function resolveAgentPath(p) {
  if (typeof p !== 'string' || !p) return null
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  if (p.startsWith('/')) return p
  return resolve(process.cwd(), p)
}
