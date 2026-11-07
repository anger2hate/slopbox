import 'dotenv/config'
import './dns-server.js'
import './ui-relay.js'
import {decryptSecrets} from './secrets.js'
import {startInterceptor} from './tls-interceptor.js'

/* The decrypted secret payload {credentials, ca}: the real upstream credentials plus the
   box's internal CA (key + cert) for minting per-SNI leaf certs. Decrypted on startup from
   SECRETS_ENCRYPTED + the mounted key file (deleted on use); held in memory only. */
const secrets = decryptSecrets()
const credentials = secrets.credentials ?? {refs: {}}
const ca = secrets.ca ?? null

/* Transparent 80/443 interception with allowlisted credential swap (see docs/tls-interceptor.md).
   The allowlist (services) is sourced from the box's config.yml in the new setup; it is not wired
   here yet, so the interceptor starts with no allowlisted services until that lands. */
startInterceptor({providers: {}, secrets: credentials, ca})
