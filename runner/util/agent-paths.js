/* Container-side target paths for the agent's generated runtime mounts.
 *
 * The runner binds box-local runtime material (the internal CA cert and the generated
 * credential manifest) into the agent at fixed locations under a single `/root/.slopbox/`
 * prefix. Keeping one prefix — and every target derived from it in one leaf module — means the
 * bind targets assembled in lib/compose.js, the env value in docker/compose.yaml, and the
 * entrypoint's placement wiring can't drift apart as parallel literals.
 */

// The single container-side directory the agent's generated mounts live under.
export const AGENT_DIR = '/root/.slopbox'

// Individidual mount targets, all derived from AGENT_DIR (never hand-interpolated).
export const AGENT_CA_CERT = `${AGENT_DIR}/ca/ca.crt`
export const AGENT_MANIFEST = `${AGENT_DIR}/agent/manifest.json`

/* Store-relative segment of the manifest (single source for the host path in
   runner/agent/credentials.js and the container target above). */
export const AGENT_MANIFEST_REL = 'agent/manifest.json'
