import 'dotenv/config'
import './dns-server.js'
import './ui-relay.js'
import {decryptSecrets} from './secrets.js'
import {startInterceptor} from './tls-interceptor.js'

/* The decrypted secret payload {credentials, ca, services}: the master credentials (real refs, for the runner's bookkeeping), the box's internal CA (key + cert) for minting per-SNI leaf certs, and the resolved services allowlist (from config.yml) that keys SNI interception. Decrypted on startup from SECRETS_ENCRYPTED + the mounted key file (deleted on use); held in memory only. */
const secrets = decryptSecrets()
const ca = secrets.ca ?? null
const services = secrets.services ?? []

/* Transparent 80/443 interception with proxy_secret -> real-key swap for allowlisted hosts
   (see docs/guard-services/README.md). The allowlist is resolved from the box's config.yml
   `services:` by the runner and shipped inside the sealed payload. */
startInterceptor({services, ca})
