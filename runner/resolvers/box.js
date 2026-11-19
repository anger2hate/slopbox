import {existsSync} from 'node:fs'

import {resolveBase} from '#runner/resolvers/base.js'
import {resolveMode} from '#runner/resolvers/mode.js'
import {resolveApiProxy} from '#runner/resolvers/guard.js'
import {resolveEgress} from '#runner/resolvers/egress.js'
import {readValidatedConfig} from '#runner/resolvers/config.js'
import {SERVICE, UI_PUBLISH_SERVICE, AGENT_PORT, COMPOSE_FILE} from '#runner/resolvers/topology.js'
import {proxySubnet, guardIp, agentIp, uiHostPort} from '#runner/resolvers/network.js'
import {configDir, clonePath, configPath, mountPath, workspacePath, stateDir, volumesFile} from '#runner/resolvers/layout.js'
import {isRunning, hostPort} from '#runner/wrappers/docker.js'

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

  const cloneDir = clonePath(base.path)
  const repoExists = existsSync(cloneDir)

  const configFile = configPath(base.path)
  const configExists = existsSync(configFile)
  const config = configExists ? await readValidatedConfig(base.path) : null
  const apiProxy = await resolveApiProxy(base.path)
  const egress = resolveEgress(config)

  const opts = {files: [COMPOSE_FILE], project: base.project, env: {...process.env, SLOPBOX_UI_PORT: String(uiHostPort(base.path))}}
  const running = await isRunning({...opts, service: SERVICE})
  const host = running
    ? await hostPort({...opts, service: UI_PUBLISH_SERVICE, port: AGENT_PORT})
    : null

  return Object.freeze({
    ...base,
    mode,
    mount: mountPath(base.path, mode),
    config,
    configExists,
    configPath: configFile,
    configDir: configDir(base.path),
    clonePath: cloneDir,
    workspacePath: workspacePath(base.path),
    stateDir: stateDir(base.path),
    composeFile: COMPOSE_FILE,
    // Generated override carrying the assembled `volumes:` list (see lib/compose.js); passed as a second `-f` so Compose merges it into the base file.
    composeVolumesFile: volumesFile(base.path),
    // The whole box = the agent + guard containers plus the shared subnet they live on.
    service: SERVICE,
    agentPort: AGENT_PORT,
    uiHostPort: uiHostPort(base.path),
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
