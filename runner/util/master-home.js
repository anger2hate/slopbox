import {homedir} from 'node:os'
import {join} from 'node:path'

/*
 * The single host-side master dsh home resolver. Auth, provider discovery
 * (agent/credentials.js), profile seeding (agent/dsh.js), and secret sealing
 * (lib/secrets.js) must all share this rule so the setup UI, the `up` credential
 * resolution, and the runtime seal never drift apart.
 *
 * Resolution:
 *   DSH_HOME_MASTER, when set; otherwise ~/.dsh
 *
 * `DSH_HOME` configures dsh *inside* a container and must not replace this host-side
 * override; it is deliberately ignored here.
 */
export function masterHome(env = process.env) {
  return env.DSH_HOME_MASTER || join(homedir(), '.dsh')
}
