import {homedir} from 'node:os'
import {join} from 'node:path'

/*
 * The single host-side master dsh home resolver. Auth, provider discovery
 * (agent/credentials.js), profile seeding (agent/dsh.js), and secret sealing
 * (lib/secrets.js) must all share this rule so the setup UI, the `up` credential
 * resolution, and the runtime seal never drift apart.
 *
 * Resolution:
 *   DSH_HOME_MASTER, when set; otherwise ~/.slopbox/dsh/default
 *
 * The host master home lives under `~/.slopbox/dsh/default` rather than dsh's own
 * `~/.dsh` so slopbox never collides with (or mutates) an unrelated deepseek dsh home.
 * The extra `default` segment reserves room for multiple host setups (profiles) later.
 *
 * `DSH_HOME` configures dsh *inside* a container and must not replace this host-side
 * override; it is deliberately ignored here.
 */
export function masterHome(env = process.env) {
  return env.DSH_HOME_MASTER || join(homedir(), '.slopbox', 'dsh', 'default')
}
