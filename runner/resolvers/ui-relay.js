/*
 * Assembles `box.ui_relay` — UI relay / publish facts. The published UI address is
 * `127.0.0.1:<port>`; the loopback IP is hardcoded in docker/compose.yaml and up.js,
 * so we surface only the deterministic port as a derived fact (the IP is loopback
 * by definition and not a box-varying fact).
 */
import {uiHostPort} from '#runner/resolvers/network.js'

// The service that publishes the agent UI port to the host: the guard (the agent sits on the internal sandbox_net, where Docker won't publish ports; the guard relays to it).
export const UI_PUBLISH_SERVICE = 'guard'

export function resolveUiRelay(host) {
  return Object.freeze({
    // Deterministic loopback publish port, derived from the box path.
    host_port: uiHostPort(host.path),
    // Service that publishes the port (currently `guard`).
    publish_service: UI_PUBLISH_SERVICE
  })
}
