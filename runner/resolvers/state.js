/*
 * Assembles `box.state` — derived durable-state booleans (config.yaml exists
 * and whether the workdir has been materialized). These are *not* the config data; the
 * validated config object itself belongs under `box.config`.
 *
 * A pure leaf that takes already-derived inputs and never imports `box.js`.
 */
import {existsSync} from 'node:fs'

export function resolveState(host, {configExists}) {
  return Object.freeze({
    config_exists: configExists,
    // Whether the workdir has been materialized (a host path on disk).
    repo_exists: existsSync(host.workdir_path)
  })
}