import 'dotenv/config'
import './dns-server.js'
import './ui-relay.js'
import {readFileSync} from 'node:fs'
import {decryptSecrets} from './secrets.js'
import {startInterceptor} from './tls-interceptor.js'

/* The decrypted secret payload {credentials, services}: the master credentials (real refs, for the runner's bookkeeping) and the resolved services allowlist (whose per-service key fields are real upstream keys). Decrypted on startup from SECRETS_ENCRYPTED + the mounted key file (deleted on use); held in memory only. */
const secrets = decryptSecrets()
const services = secrets.services ?? []

/* The box's internal CA is NOT secret — it is generated on the host and reused across
   restarts; the guard reads key + cert from a plaintext read-only mount (compose.yml
   mounts <box>/.slopbox/ca at CA_DIR), for minting per-SNI leaf certs. */
const caDir = process.env.CA_DIR
let ca = null
if (caDir) {
  try {
    ca = {
      key: readFileSync(`${caDir}/ca.key`, 'utf8'),
      cert: readFileSync(`${caDir}/ca.crt`, 'utf8')
    }
  } catch {
    ca = null // missing/malformed CA: interceptor degrades to raw-pipe (signer null)
  }
}

/* Transparent 80/443 interception with proxy_secret -> real-key swap for allowlisted hosts
   (see docs/guard-services/README.md). The allowlist is resolved from the box's config.yml
   `services:` by the runner and shipped inside the sealed payload. */
startInterceptor({services, ca})
