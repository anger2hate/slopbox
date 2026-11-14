import {fileURLToPath} from 'node:url'

// The agent service in docker/compose.yml, and the agent port it serves.
export const SERVICE = 'agent'
export const AGENT_PORT = 3080

// The service that publishes the agent UI port to the host: the guard (the agent sits on the internal sandbox_net, where Docker won't publish ports; the guard relays to it).
export const UI_PUBLISH_SERVICE = 'guard'

// The compose file for every box stack lives at <repo>/docker/compose.yml.
export const COMPOSE_FILE = fileURLToPath(new URL('../../docker/compose.yml', import.meta.url))
