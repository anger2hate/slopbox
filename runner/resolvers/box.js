/*
 * Resolve `path` into the namespaced box-facts object. This is the single read-only
 * resolution shared by every single-box verb (up/down/status/clear); a resolver never
 * writes, clones, or mutates docker — it only *reports* facts, so any action can assume
 * every field is present and reach into `box` for anything (verbose mode just dumps the
 * object).
 *
 * Mutation is deliberately absent here and belongs downstream in the verbs: `up`
 * provisions the workdir (when `state.workdir_exists` is false) and writes a missing
 * config.yaml after it receives this object.
 *
 * The segmentation (docs/slo-18-box-refactor.md) mirrors the resolver filenames: each
 * sub-object is resolved by a same-named resolver (`box.host` → `host.js`,
 * `box.network` → `network.js`, …) and this module only orchestrates them.
 */
import {basename} from 'node:path'

import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveHost, projectName} from '#runner/resolvers/host.js'
import {resolveAgent} from '#runner/resolvers/agent.js'
import {resolveState} from '#runner/resolvers/state.js'
import {resolveUiRelay} from '#runner/resolvers/ui-relay.js'
import {resolveRuntime} from '#runner/resolvers/runtime.js'
import {resolveNetwork} from '#runner/resolvers/network.js'
import {resolveGuard} from '#runner/resolvers/guard.js'
import {resolveConfig} from '#runner/resolvers/config.js'
import {resolveMounts} from '#runner/resolvers/mounts.js'

// The path-derived core every verb needs: an absolute, directory-guarded box path plus its compose project name and basename. Mode/workdir/config/api_proxy are added below.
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

  const host = resolveHost(base)
  const {mode: resolvedMode, config, configExists, apiProxy} = await resolveConfig(base, {mode})
  const agent = resolveAgent(host)
  const network = resolveNetwork(host, config)
  const uiRelay = resolveUiRelay(host)
  const state = resolveState(host, {configExists})
  const runtime = await resolveRuntime(host, uiRelay, agent)

  return Object.freeze({
    host,
    agent,
    guard: resolveGuard(),
    network,
    ui_relay: uiRelay,
    // The resolved extra-mount records (empty when none declared); the workdir is the fixed point and not repeated here.
    mounts: resolveMounts(base.path, config),
    state,
    config: Object.freeze({
      raw: config,
      mode: resolvedMode,
      // The workdir's effective read-only flag: `workdir.read_only` if declared, else the mode default (`repo → false`, `dir → true`). Derived here so compose (`:ro`) and provisioning (`workdir.js`) share one fact without a lib→lib edge.
      read_only: config?.workdir?.read_only ?? (resolvedMode === 'dir'),
      api_proxy: apiProxy
    }),
    runtime
  })
}
