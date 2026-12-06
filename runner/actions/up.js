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
import {openUrl, shouldAutoOpen} from '#runner/wrappers/open.js'
import {withSpinner} from '#runner/util/renderer.js'

export async function up({path = '.', mode, logs = false, open = true, opener, autoOpenGate} = {}) {
  const startedAt = performance.now()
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
  await withSpinner('starting agent', (onOutput) => docker.up({...opts, onOutput}), {
    tool: 'docker',
    fallback: false
  })

  // The URL is the deliverable — print it last, before optional log following.
  const token = await withSpinner(
    'web UI starting (up to 90s on a cold boot)',
    () => dsh.waitForToken(box, opts),
    {tool: 'agent'}
  )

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

  /* Auto-open in the host browser: interactive local TTY, unless `--no-open`. Best-effort; a
     failed open never fails the command, and it is suppressed when following logs owns focus. */
  const autoOpen = open && (autoOpenGate ?? shouldAutoOpen)()
  if (autoOpen && !logs) await openUrl(url, {opener})

  if (!logs) return
  const {code, signal} = await docker.followLogs({...opts, service: box.agent.service})
  if (!signal) process.exitCode = code ?? 1
}
