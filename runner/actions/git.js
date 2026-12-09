import {runGitPassThrough, fetchRemote} from '#runner/wrappers/git.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {UserError} from '#runner/util/user-error.js'
import {log, style} from '#runner/util/renderer.js'

/*
 * `slopbox git <args...>` — pure passthrough (spec §1). Resolve the box the same way
 * `status`/`up` do, enforce the provisioned-workdir precondition, then run the user's git
 * with cwd set to the box workdir, inheriting stdio and exiting with git's own exit code.
 *
 * Every git argument and flag is forwarded verbatim — no allow/deny list, no rewriting, and
 * no interpretation of the subcommand (spec §1). The `agent` remote wiring is a separate `up`
 * side effect (`runner/lib/repo.js`), never something this command intercepts.
 */

/* Resolve the box and enforce the critical precondition: the workdir must exist on disk before
   git is consulted — the class of mistake (`git -C` against a missing path silently operating
   on the wrong tree) this command exists to remove (spec §2). */
async function resolveProvisionedBox({path}) {
  const box = await resolveBox({path})
  if (!box.status.workdir_exists) {
    throw new UserError('no workdir yet — run `slopbox up`')
  }
  return box
}

// Passthrough arm: forward every git arg verbatim, set git's cwd, inherit stdio, exit git's code.
async function passThrough(box, gitArgs) {
  const {code, signal} = await runGitPassThrough({cwd: box.host.workdir_path, args: gitArgs})
  process.exitCode = signal ? 1 : (code ?? 1)
}

export async function git(gitArgs = [], {path = '.'} = {}) {
  const box = await resolveProvisionedBox({path})

  // Best-effort silent sync first: a failed/unreachable remote never blocks the user's command.
  await fetchRemote('origin', box.host.workdir_path)
  // Pull the agent's work back into the host repo (repo boxes only; dir boxes lack `agent`).
  if (box.host.is_repo) await fetchRemote('agent', box.host.path)

  log.info(`${style.dim('agent@')}${style.dim(box.host.name)} $ ${style.dim('git')} ${style.dim(gitArgs.join(' '))}`)
  await passThrough(box, gitArgs)
}
