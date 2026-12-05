import * as workdir from '#runner/lib/workdir.js'
import * as dsh from '#runner/agent/dsh.js'
import * as credentials from '#runner/agent/credentials.js'
import * as docker from '#runner/wrappers/docker.js'
import * as secrets from '#runner/lib/secrets.js'
import * as ca from '#runner/lib/ca.js'
import * as store from '#runner/lib/store.js'
import * as compose from '#runner/lib/compose.js'
import * as gate from '#runner/lib/gate.js'
import * as gitignore from '#runner/lib/gitignore.js'
import * as diagnostics from '#runner/lib/diagnostics.js'
import {ensureAgentRemote} from '#runner/lib/agent-remote.js'
import * as report from '#runner/actions/reports/up.js'
import * as boxResolver from '#runner/resolvers/box.js'

export async function up({path = '.', mode, logs = false} = {}) {
  const box = await boxResolver.resolveBox({path, mode})
  await gate.enforceUp(box)

  // Host store, in-tree hygiene, and the redacted resolution snapshot.
  await store.ensureSymlink(box)
  gitignore.ensureStoreIgnored(box)
  await diagnostics.writeResolvedBox(box)

  // Materialize everything the agent mounts, then its runtime configuration.
  await workdir.ensureWorkdir(box)
  await workdir.ensureMounts(box)
  await ca.ensureBoxCa(box)

  // Wire the host repo's `agent` remote (default on; opt out via workdir.git_remote: false).
  if (box.config.git_remote) {
    await ensureAgentRemote(box)
  }

  const seeded = await credentials.seedAgentConfig(box)
  const sealed = await secrets.sealBoxSecrets(box, seeded)
  await dsh.seedDshHome(box)
  await compose.writeVolumesOverride(box)

  const opts = compose.upOptions(box, sealed)
  report.preBuild(box)
  await docker.up(opts)

  // The URL is the deliverable — print it last, before optional log following.
  report.waitingForUrl()
  const token = await dsh.waitForToken(box, opts)

  // Tokenless readiness is a failed result: empty stdout + nonzero exit (spec §4).
  if (token === null) {
    if (await secrets.reapSecretsKey(box)) report.leftoverSecretsKey(box)
    report.notReady(box)
    process.exitCode = 1
    return
  }

  report.ready(box, token)

  // Reap the backstop to the guard's delete-on-use; warn if it was never consumed.
  if (await secrets.reapSecretsKey(box)) report.leftoverSecretsKey(box)

  if (!logs) return
  const {code, signal} = await docker.followLogs({...opts, service: box.agent.service})
  if (!signal) process.exitCode = code ?? 1
}
