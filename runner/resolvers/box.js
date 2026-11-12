import {existsSync} from 'node:fs'
import {join} from 'node:path'

import {resolveBase} from '#runner/resolvers/base.js'
import {resolveMode} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'
import {resolveEgress} from '#runner/resolvers/egress.js'
import {readValidatedConfig} from '#runner/resolvers/config.js'
import {SERVICE, UI_PUBLISH_SERVICE, AGENT_PORT, COMPOSE_FILE} from '#runner/resolvers/topology.js'
import {proxySubnet, guardIp, agentIp} from '#runner/resolvers/network.js'
import {repoClonePath, configPath} from '#runner/resolvers/paths.js'
import {isRunning, hostPort} from '#runner/wrappers/docker.js'

// On-disk layout constants for a box's durable state — the single source of truth for where a box's config, clone, and misc runtime state live under `<box>/.slopbox`.
export const CONFIG_DIR = '.slopbox'
export const CONFIG_FILE = 'config.yml'
export const CLONE_DIR = 'agent-repo'

// <box>/.slopbox root: accepts a raw path string or the box-facts object carrying `.path`.
export function configDir(box) {
  const root = typeof box === 'string' ? box : box.path
  return join(root, CONFIG_DIR)
}

/*
 * Resolve `path` into one monolithic, fully-populated box-facts object. This is the
 * single read-only resolution shared by every single-box verb (up/down/status/clear); a
 * resolver never writes, clones, or mutates docker — it only *reports* facts, so any
 * action can assume every field is present and reach into `box` for anything (verbose
 * mode just dumps the object).
 *
 * Mutation is deliberately absent here and belongs downstream in the verbs: `up` clones
 * the repo (when `repoExists` is false) and writes a missing config.yml after it receives
 * this object.
 */
export async function resolveBox({path = '.'} = {}) {
  const base = resolveBase({path})

  // Mode is resolved read-only: an explicit config.yml `mode` wins, else auto-detect; a missing config.yml is NOT written here (that is `up`'s job).
  const mode = await resolveMode(base.path)

  const repoPath = repoClonePath(base.path)
  const repoExists = existsSync(repoPath)

  const configFile = configPath(base.path)
  const configExists = existsSync(configFile)
  const config = configExists ? await readValidatedConfig(base.path) : null
  const apiProxy = await resolveApiProxy(base.path)
  const egress = resolveEgress(config)

  const opts = {file: COMPOSE_FILE, project: base.project}
  const running = await isRunning({...opts, service: SERVICE})
  const host = running
    ? await hostPort({...opts, service: UI_PUBLISH_SERVICE, port: AGENT_PORT})
    : null

  return Object.freeze({
    ...base,
    mode,
    mount: mode === 'repo' ? repoPath : base.path,
    config,
    configExists,
    configPath: configFile,
    configDir: configDir(base.path),
    clonePath: repoPath,
    composeFile: COMPOSE_FILE,
    // The whole box = the agent + guard containers plus the shared subnet they live on.
    service: SERVICE,
    agentPort: AGENT_PORT,
    uiPublishService: UI_PUBLISH_SERVICE,
    subnet: proxySubnet(base.path),
    guardIp: guardIp(base.path),
    agentIp: agentIp(base.path),
    apiProxy,
    egress,
    repoExists,
    isRunning: running,
    host
  })
}
