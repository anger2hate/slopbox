/*
 * Assembles `box.status` — derived booleans about the durable store (whether any config
 * layer exists, whether the workdir has been materialized, whether the box was
 * provisioned before — the store symlink exists — and the origin of the effective mode).
 * These are *not* the config data; the validated config object itself belongs under
 * `box.config`. `status` reports what is true; `store` names report where bytes live.
 *
 * A pure leaf that takes already-derived inputs and never imports `box.js`.
 */
import {existsSync, lstatSync} from 'node:fs'
import {join} from 'node:path'

export function resolveStatus(host, {configExists, configLayers, modeOrigin}) {
  return Object.freeze({
    config_exists: configExists,
    // Which human-authored layers exist, so status never shows a nonexistent config path.
    config_layers: Object.freeze(configLayers),
    // Whether the workdir has been materialized (a host path on disk).
    workdir_exists: existsSync(host.workdir_path),
    // Consent-by-existence: provisioned when `.slopbox` is a store symlink (not a real dir).
    provisioned: isStoreSymlink(host.path),
    // Where the effective mode came from (--mode / root / hidden / detected).
    mode_origin: modeOrigin ?? 'detected'
  })
}

function isStoreSymlink(boxPath) {
  try {
    return lstatSync(join(boxPath, '.slopbox')).isSymbolicLink()
  } catch {
    return false
  }
}