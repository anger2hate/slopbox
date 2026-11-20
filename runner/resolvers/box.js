/*
 * Resolve `path` into the namespaced box-facts object. This is the single read-only
 * resolution shared by every single-box verb (up/down/status/clear); a resolver never
 * writes, clones, or mutates docker — it only *reports* facts, so any action can assume
 * every field is present and reach into `box` for anything (verbose mode just dumps the
 * object).
 *
 * Mutation is deliberately absent here and belongs downstream in the verbs: `up` clones
 * the repo (when `state.repo_exists` is false) and writes a missing config.yml after it
 * receives this object.
 *
 * The segmentation (docs/slo-18-box-refactor.md) mirrors the resolver filenames: each
 * sub-object is resolved by a same-named resolver (`box.host` → `host.js`,
 * `box.network` → `network.js`, …) and this module only orchestrates them.
 */
import {resolveBase} from '#runner/resolvers/base.js'
import {resolveHost} from '#runner/resolvers/host.js'
import {resolveAgent} from '#runner/resolvers/agent.js'
import {resolveState} from '#runner/resolvers/state.js'
import {resolveUiRelay} from '#runner/resolvers/ui-relay.js'
import {resolveRuntime} from '#runner/resolvers/runtime.js'
import {resolveNetwork} from '#runner/resolvers/network.js'
import {resolveGuard} from '#runner/resolvers/guard.js'
import {resolveConfig} from '#runner/resolvers/config.js'

export async function resolveBox({path = '.'} = {}) {
  const base = resolveBase({path})

  const host = resolveHost(base)
  const {mode, config, configExists, apiProxy} = await resolveConfig(base)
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
    state,
    config: Object.freeze({
      config,
      mode,
      api_proxy: apiProxy
    }),
    runtime
  })
}