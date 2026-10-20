import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {down as composeDown, isRunning as composeIsRunning, projectName} from '#runner/lib/compose.js'
import {CONFIG_DIR, repoClonePath} from '#runner/lib/mode.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// The valid `clear` scopes. Omitting scope (bare `clear`) tears down the
// Docker stack AND deletes the whole .slopbox directory, leaving no trace.
const SCOPES = ['docker', 'agent-repo']

// `slopbox clear [scope] [--path <path>]` — remove a box and/or its state.
//
//   clear            → down the stack + delete <box>/.slopbox entirely
//   clear docker     → down the stack only
//   clear agent-repo → delete <box>/.slopbox/agent-repo only
//
// The target box defaults to the current directory; `--path` overrides it.
// All removal is idempotent (`docker compose down` and `rm -rf` both succeed
// against an already-cleared box). `down` / `isRunning` are injectable for
// tests.
export async function clear(scope, {path = '.', down = composeDown, isRunning = composeIsRunning} = {}) {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "agent-repo", or nothing)`)
  }

  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)

  if (scope === undefined || scope === 'docker') {
    const running = await isRunning({project})
    if (running) {
      console.log(`stopping agent on ${box}`)
      await down({project})
      console.log('agent stopped')
    } else if (scope === 'docker') {
      console.log(`no agent running on ${box}`)
    }
  }

  if (scope === undefined) {
    console.log(`removing slopbox state at ${join(box, CONFIG_DIR)}`)
    await rm(join(box, CONFIG_DIR), {recursive: true, force: true})
  } else if (scope === 'agent-repo') {
    console.log(`removing agent clone at ${repoClonePath(box)}`)
    await rm(repoClonePath(box), {recursive: true, force: true})
  }
}
