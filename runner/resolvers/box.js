/*
 * Resolve `path` into the namespaced box-facts object. This is the single read-only
 * resolution shared by every single-box verb (up/down/status/clear); a resolver never
 * writes, clones, or mutates docker — it only *reports* facts, so any action can assume
 * every field is present and reach into `box` for anything (verbose mode just dumps the
 * object).
 *
 * Mutation is deliberately absent here and belongs downstream in the verbs: `up`
 * provisions the workdir (when `status.workdir_exists` is false).
 */
import {basename} from 'node:path'

import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveHost, projectName} from '#runner/resolvers/host.js'
import {resolveAgent} from '#runner/resolvers/agent.js'
import {resolveStatus} from '#runner/resolvers/status.js'
import {resolveUiRelay} from '#runner/resolvers/ui-relay.js'
import {resolveRuntime} from '#runner/resolvers/runtime.js'
import {resolveNetwork} from '#runner/resolvers/network.js'
import {resolveGuard} from '#runner/resolvers/guard.js'
import {resolveConfig} from '#runner/resolvers/config.js'
import {resolveMounts} from '#runner/resolvers/mounts.js'
import {detectMode} from '#runner/resolvers/mode.js'

// Returns the absolute, directory-guarded box path plus compose project name and basename.
function resolveBase({path = '.'} = {}) {
  const absolute = resolvePath(path)
  if (!isDirectory(absolute)) {
    throw new Error(`slopbox: no directory at ${absolute}`)
  }

  return Object.freeze({
    path: absolute,
    name: basename(absolute) || 'slopbox',
    project: projectName(absolute)
  })
}

export async function resolveBox({path = '.', mode} = {}) {
  const base = resolveBase({path})

  const detectedMode = detectMode(base.path)
  const host = resolveHost(base, {isRepo: detectedMode === 'repo'})
  const resolved = await resolveConfig(base, {mode, detectedMode})
  const {mode: resolvedMode, modeDeclared, modeOrigin, config, configExists, configLayers, apiProxy} = resolved
  const agent = resolveAgent(host, config)
  const network = resolveNetwork(host, config)
  const uiRelay = resolveUiRelay(host)
  const status = resolveStatus(host, {configExists, configLayers, modeOrigin})
  const runtime = await resolveRuntime(host, uiRelay, agent)

  return Object.freeze({
    host,
    agent,
    guard: resolveGuard(),
    network,
    ui_relay: uiRelay,
    // Resolved extra-mount records (empty when none declared); the workdir is resolved elsewhere.
    mounts: resolveMounts(base.path, config),
    status,
    // Resolved api_proxy table (endpoint/hostname/keys per service); sealed for the guard on up.
    api_proxy: apiProxy,
    config: Object.freeze({
      raw: config,
      mode: resolvedMode,
      // Whether the effective mode came from an explicit flag/config declaration.
      mode_declared: modeDeclared,
      // Workdir read-only: declared value ?? mode default (dir → true); shared by compose + provisioning.
      read_only: config?.workdir?.read_only ?? (resolvedMode === 'dir'),
      // Whether `up` wires the host repo's `agent` remote (declared value ?? on).
      git_remote: config?.workdir?.git_remote !== false
    }),
    runtime
  })
}
