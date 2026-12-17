import * as workdir from '#runner/lib/workdir.js'
import * as dsh from '#runner/agent/dsh.js'
import * as credentials from '#runner/agent/credentials.js'
import * as docker from '#runner/wrappers/docker.js'
import * as secrets from '#runner/lib/secrets.js'
import * as ca from '#runner/lib/ca.js'
import * as store from '#runner/lib/store.js'
import * as compose from '#runner/lib/compose.js'
import * as gate from '#runner/lib/gate.js'
import * as repo from '#runner/lib/repo.js'
import * as diagnostics from '#runner/lib/diagnostics.js'
import * as report from '#runner/actions/reports/up.js'
import * as boxResolver from '#runner/resolvers/box.js'
import * as browser from '#runner/wrappers/open.js'
import {SERVICE as GUARD_SERVICE} from '#runner/resolvers/guard.js'

export async function up({path = '.', mode, logs = false, open = true} = {}) {
  const startedAt = performance.now()
  const box = await boxResolver.resolveBox({path, mode})
  await gate.enforceUp(box)

  // Provisioning: config, store, repo, and sealed secrets — the durable bytes before Docker.
  report.section('provisioning')
  report.configResolved(box)

  // Host store, in-tree hygiene, and the redacted resolution snapshot.
  await store.ensureSymlink(box)
  repo.ensureStoreIgnored(box)
  await diagnostics.writeResolvedBox(box)
  report.storeReady(box)

  // Materialize everything the agent mounts, then its runtime configuration.
  await workdir.ensureWorkdir(box)
  await workdir.ensureMounts(box)
  await ca.ensureBoxCa(box)
  report.repoReady(box)

  // Wire the host repo's `agent` remote (default on; opt out via workdir.git_remote: false).
  if (box.config.git_remote) {
    await repo.ensureAgentRemote(box)
  }

  const seeded = await credentials.seedAgentConfig(box)
  const sealed = await secrets.sealBoxSecrets(box, seeded)
  report.secretsSealed()
  await dsh.seedDshHome(box)
  await compose.writeVolumesOverride(box)

  const opts = compose.upOptions(box, sealed)
  report.preBuild(box)
  report.section('starting')
  await report.startingAgent((onOutput) => docker.up({...opts, onOutput}))

  // Probe each piece so the checks reflect the stack's real post-up state (mirror of down.js).
  report.networkStarted('sandbox', await docker.networkExists({name: `${box.host.project}_sandbox_net`}))
  report.networkStarted('egress', await docker.networkExists({name: `${box.host.project}_egress_net`}))
  report.agentStarted(await docker.isRunning({...opts, service: box.agent.service}))
  report.guardStarted(await docker.isRunning({...opts, service: GUARD_SERVICE}))

  // The URL is the deliverable — print it last, before optional log following.
  const token = await report.webUiStarting(() => dsh.waitForToken(box, opts))

  // Tokenless readiness is a failed result: empty stdout + nonzero exit (spec §4).
  if (token === null) {
    if (await secrets.reapSecretsKey(box)) report.leftoverSecretsKey(box)
    report.notReady(box)
    process.exitCode = 1
    return
  }

  const address = `127.0.0.1:${box.ui_relay.host_port}`
  const url = dsh.webUrl(address, token)
  report.ready(url, performance.now() - startedAt)

  // Reap the backstop before optional host-browser work; warn if it was never consumed.
  if (await secrets.reapSecretsKey(box)) report.leftoverSecretsKey(box)

  /* Open in the host browser: interactive local TTY, unless `--no-open`. npm-style: prompt the
     user to press ENTER (best-effort; a failed open never fails the command) and suppress it
     when following logs owns focus. */
  if (open && !logs && browser.shouldAutoOpen()) await browser.promptToOpen(url)

  if (!logs) return
  const {code, signal} = await docker.followLogs({...opts, service: box.agent.service})
  if (!signal) process.exitCode = code ?? 1
}
