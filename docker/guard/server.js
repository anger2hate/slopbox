import 'dotenv/config'
import './services/ui-relay.js'
import {readFileSync} from 'node:fs'
import {decryptSecrets} from './util/secrets.js'
import {startInterceptor} from './services/tls-interceptor.js'
import {startDnsServer} from './services/dns-server.js'

/* The decrypted secret payload {credentials, api_proxy}: the master credentials (real refs, for the runner's bookkeeping) and the resolved api_proxy table (whose per-service key fields are real upstream keys). Decrypted on startup from SECRETS_ENCRYPTED + the mounted key file (deleted on use); held in memory only. */
const secrets = decryptSecrets()
const apiProxy = secrets.api_proxy ?? []
const egressMode = process.env.SLOPBOX_EGRESS === 'off' ? 'off' : 'on'

/* The box's internal CA is NOT secret — it is generated on the host and reused across
   restarts; the guard reads key + cert from a plaintext read-only mount (compose.yaml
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
   (see docs/guard-services/README.md). The table is resolved from the box's config.yaml
   `guard.api_proxy:` by the runner and shipped inside the sealed payload. */
startInterceptor({services: apiProxy, ca, egressMode})

/* DNS forwarder with an egress gate: in 'off' mode it REFUSES non-allowlisted lookups so DNS
   cannot be used to resolve (or exfiltrate to) arbitrary domains. The allowlist is the set of
   api_proxy origin hostnames; the guard's own compose-internal names keep resolving via the
   embedded resolver only when they hit an allowlisted / non-gated path. */
const dnsAllowlist = apiProxy.map((s) => s.hostname).filter(Boolean)
startDnsServer({allowlist: dnsAllowlist, egressMode})
