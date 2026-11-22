/* The two workdir modes. Auto-detection may only ever *produce* `repo`; `dir` mode must be
   declared explicitly (flag or `workdir.mode` in a config layer) — see the dir-mode gate in
   lib/gate.js. The runner never persists a mode anywhere: flags are per-invocation and the
   old `declared-mode` record is gone (docs/config-layering.md). */
export const MODES = ['dir', 'repo']

export function isMode(value) {
  return typeof value === 'string' && MODES.includes(value)
}