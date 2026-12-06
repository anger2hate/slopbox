import {execFileSync} from 'node:child_process'
import {argv, env} from 'node:process'

import {
  layer3Rules,
  loadNetworkAllowlist,
  resolveLayer3Destinations
} from '../lib/network-policy.js'

const [, , internalIf, egressIf] = argv
if (!internalIf || !egressIf) {
  throw new TypeError('usage: install-network-allowlist.js <internal-interface> <egress-interface>')
}

// Resolve before touching the off-mode tail so a DNS failure aborts startup atomically.
const entries = loadNetworkAllowlist(env.SLOPBOX_ALLOWLIST)
const destinations = await resolveLayer3Destinations(entries)
const rules = layer3Rules(destinations, internalIf, egressIf)
for (const rule of rules) execFileSync('iptables', rule, {stdio: 'inherit'})

console.error(JSON.stringify({
  event: 'network-allowlist-forward',
  entries: entries.length,
  destinations: destinations.length,
  terminalReject: true
}))
