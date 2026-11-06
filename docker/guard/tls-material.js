/*
 * TLS material for the interceptor (placeholder — see docs/tls-interceptor.md).
 *
 * DEFERRED (how secrets reach the guard): the source and mounting of the CA
 * key/cert and the upstream CA bundle are a later milestone. Until then this module
 * reads them from the environment (never from disk, and never baked into the image)
 * so the guard can run without terminating TLS; each value is `undefined` when
 * absent, which the interceptor treats as "cannot mint a cert yet".
 *
 *   SERVER_CERT  — the guard's CA-signed cert presented to the agent (server half).
 *   SERVER_KEY   — the matching private key.
 *   UPSTREAM_CA  — the CA bundle trusted for the real origin (client half).
 */

export const SERVER_CERT = process.env.TLS_SERVER_CERT
export const SERVER_KEY = process.env.TLS_SERVER_KEY
export const UPSTREAM_CA = process.env.TLS_UPSTREAM_CA
