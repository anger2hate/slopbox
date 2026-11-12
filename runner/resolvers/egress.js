/*
 * Resolves the box's `config.yml` `network.egress:` switch into a normalized
 * 'on' | 'off' value. This is a *network* policy (not a guard credential table),
 * so it rides a plain env var to the guard rather than the sealed secret payload.
 * See docs/network-egress.md.
 *
 * - 'off' -> the agent may reach only the guard and `guard.api_proxy` hosts.
 * - 'on'  (default, including when the key is absent) -> today's behavior.
 */

// Pure: takes the already-validated config object, returns 'on' | 'off'; 'off' is the only value that tightens the boundary, everything else is 'on'.
export function resolveEgress(config) {
  return config?.network?.egress === 'off' ? 'off' : 'on'
}
