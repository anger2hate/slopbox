import 'dotenv/config'
import './services/ui-relay.js'
import {readFileSync} from 'node:fs'
import {decryptSecrets} from './util/secrets.js'
import {startInterceptor} from './services/tls-interceptor.js'
import {startDnsServer} from './services/dns-server.js'
import {loadNetworkAllowlist} from './lib/network-policy.js'

// Decrypted payload: master credentials + api_proxy table (real keys), held in memory only.
const secrets = decryptSecrets()
const apiProxy = secrets.api_proxy ?? []
const egressMode = process.env.SLOPBOX_EGRESS === 'off' ? 'off' : 'on'
const networkAllowlist = loadNetworkAllowlist()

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

/* Transparent 80/443 interception with fake -> real-key swap for allowlisted hosts
   (see docs/guard-services/README.md). The table is resolved from the box's local.yaml
   `api_proxy:` by the runner and shipped inside the sealed payload. */
startInterceptor({services: apiProxy, ca, egressMode, networkAllowlist})

/* DNS forwarder with an egress gate: in 'off' mode it REFUSES non-allowlisted lookups so DNS
   cannot be used to resolve (or exfiltrate to) arbitrary domains. Admission is the union of
   api_proxy origins (including their subdomains) and exact network.allowlist hostnames. */
const dnsAllowlist = apiProxy.map((s) => s.hostname).filter(Boolean)
startDnsServer({allowlist: dnsAllowlist, networkAllowlist, egressMode})
