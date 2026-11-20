/*
 * Assembles `box.ui_relay` — UI relay / publish facts. The published UI address is
 * `127.0.0.1:<port>`; loopback is hardcoded in docker/compose.yml and up.js, so we
 * surface only the port as a derived fact and keep the IP as an explicit constant
 * (docs/slo-18-box-refactor.md, decision 1).
 *
 * A pure leaf: imports network.js/topology.js; never imports `box.js`.
 */
import {uiHostPort} from '#runner/resolvers/network.js'
import {UI_PUBLISH_SERVICE} from '#runner/resolvers/topology.js'

// The loopback host the UI publishes on (constant — hardcoded in docker/compose.yml).
export const UI_HOST_IP = '127.0.0.1'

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