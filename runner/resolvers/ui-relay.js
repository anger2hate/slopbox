/*
 * Assembles `box.ui_relay` — UI relay / publish facts. The published UI address is
 * `127.0.0.1:<port>`; loopback is hardcoded in docker/compose.yaml and up.js, so we
 * surface only the port as a derived fact and keep the IP as an explicit constant
 * (docs/slo-18-box-refactor.md, decision 1).
 */
import {uiHostPort} from '#runner/resolvers/network.js'

// The loopback host the UI publishes on (constant — hardcoded in docker/compose.yaml).
export const UI_HOST_IP = '127.0.0.1'

// The service that publishes the agent UI port to the host: the guard (the agent sits on the internal sandbox_net, where Docker won't publish ports; the guard relays to it).
export const UI_PUBLISH_SERVICE = 'guard'

export function resolveUiRelay(host) {
  return Object.freeze({
    // Deterministic loopback publish port, derived from the box path.
    host_port: uiHostPort(host.path),
    // Constant `127.0.0.1` (introduced for symmetry; not currently read from anywhere).
    host_ip: UI_HOST_IP,
    // Service that publishes the port (currently `guard`).
    publish_service: UI_PUBLISH_SERVICE
  })
}
