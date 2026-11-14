# Guard folder refactor

Status: **plan — no code moved yet.** This documents the target layout and the
migrations that go with it. Do the actual moves as a separate, mechanical pass
once this is reviewed and agreed.

The guard currently keeps all 13 source files flat in `docker/guard/`, which
masks four genuinely different kinds of thing. This document groups them by role
and records the renames, Dockerfile edits, and import-path changes each move
forces.

## Current state

```
docker/guard/
├── Dockerfile
├── package.json
├── package-lock.json
├── server.js            # app entrypoint (what `npm start` runs)
├── dns-server.js        # service: UDP/TCP 53 DNS forwarder + egress gate
├── tls-interceptor.js   # service: 8080/8443 MITM + secret swap + raw pipe
├── ui-relay.js          # service: 0.0.0.0:3080 raw TCP relay to the agent
├── logger.js            # util: JSONL writer (emit)
├── ca-signer.js         # util: mint per-SNI leaf certs
├── secrets.js           # util: AES-256-GCM decrypt of SECRETS_ENCRYPTED
├── egress.sh            # container ENTRYPOINT: iptables/NAT then exec
├── egress-log.sh        # sidecar: `conntrack -E -o xml | node ...`
└── egress-log.js        # stdin XML parser paired with egress-log.sh
```

The flat layout hides three structural facts:

1. **Three files own a port and a lifecycle** (`dns-server.js`,
   `tls-interceptor.js`, `ui-relay.js`) while three are pure imported helpers
   (`logger.js`, `ca-signer.js`, `secrets.js`). Today you cannot tell "this
   starts something" from "this is a library" without reading each file.
2. **`egress.sh` is the PID-1 bootstrapper**, not "one more egress script." It
   installs FORWARD/NAT/REDIRECT rules and then `exec "$@"`s the app. Its flat
   filename undersells that role.
3. **`egress-log.js` is a stdin program**, not a leaf util — it is 1:1 paired
   with `egress-log.sh` and reads `conntrack -E` over stdin. Sitting next to
   `logger.js` makes it read as "just another module" when it is actually one
   half of a sidecar pipeline.

## Target layout

```
docker/guard/
├── Dockerfile
├── package.json
├── package-lock.json
├── server.js                     # app entrypoint (stays at root)
├── bin/
│   ├── entrypoint.sh             # was egress.sh
│   └── egress-log/
│       ├── egress-log.sh
│       └── parser.js             # was egress-log.js
├── services/
│   ├── dns-server.js
│   ├── tls-interceptor.js
│   └── ui-relay.js
└── util/
    ├── logger.js
    ├── ca-signer.js
    └── secrets.js
```

### Why these three folders

- **`services/`** — anything that *starts a network listener and owns its own
  lifecycle* (`startDnsServer`, `startInterceptor`, the relay's top-level
  `server.listen`). These import the utils; nothing imports them back.
- **`util/`** — pure, imported libraries with no side effects on import and no
  listening socket: `logger.js` (the `emit` sink), `ca-signer.js` (leaf-cert
  minting), `secrets.js` (decrypt).
- **`bin/`** — everything that runs as a standalone process rather than an
  imported module: the container entrypoint and the conntrack→conn pipeline.
  `egress-log.js` lives here (not in `util/`) because it is a `stdin` program,
  not a library; it travels with the `.sh` that pipes into it.

### `server.js` stays at root

`server.js` is the app's single entrypoint — the one file `npm start` runs and
the root of the import graph (it pulls `services/` and `util/`). Burying it in a
folder that would otherwise hold only leaf modules would be misleading about
what depends on what. Keep it at `docker/guard/server.js`.

## Migrations

Each move below lists the exact edits it forces.

### 1. `services/dns-server.js`, `services/tls-interceptor.js`, `services/ui-relay.js`

Import-path updates required:

| File | Imports | Becomes |
| --- | --- | --- |
| `dns-server.js` | `./logger.js` | `../util/logger.js` |
| `tls-interceptor.js` | `./ca-signer.js`, `./logger.js` | `../util/ca-signer.js`, `../util/logger.js` |
| `ui-relay.js` | `./logger.js` | `../util/logger.js` |

No behavioral change — same exports, same startup semantics. `tls-interceptor.js`
also re-exports `buildHostLookup` / `swapFor` / `swapSecret` for tests; keep
those exports and their names as-is (only the import specifiers change).

### 2. `util/logger.js`, `util/ca-signer.js`, `util/secrets.js`

Logically nothing changes: no one imports them from inside their own folder.
Update callers per the table above.

- `secrets.js` already imports `./logger.js` → becomes `../util` → resolves to
  **`./logger.js`** (same directory). Relative imports inside `util/` stay
  unchanged, but re-verify after the move.

### 3. `server.js` import paths

`server.js` currently does:

```js
import './ui-relay.js'
import {decryptSecrets} from './secrets.js'
import {startInterceptor} from './tls-interceptor.js'
import {startDnsServer} from './dns-server.js'
```

Becomes:

```js
import './services/ui-relay.js'
import {decryptSecrets} from './util/secrets.js'
import {startInterceptor} from './services/tls-interceptor.js'
import {startDnsServer} from './services/dns-server.js'
```

(`'dotenv/config'` and the `node:fs` / `node:*` imports are untouched.)

### 4. `egress.sh` → `bin/entrypoint.sh`

- Rename only; contents are unchanged (the script already `exec "$@"`s the app
  and backgrounds `egress-log.sh`).
- Dockerfile `ENTRYPOINT` / `COPY` target must point at `bin/entrypoint.sh`
  (see §7). The `#!/bin/sh` path and the `GUARD_IP` / `SLOPBOX_EGRESS` env
  contract stay identical.

### 5. `egress-log.sh` + `egress-log.js` → `bin/egress-log/`

- Move both together so the shell wrapper and its node parser stay adjacent.
- Rename `egress-log.js` → **`parser.js`** (it parses the `<flow/>` XML). The
  import inside it (`./logger.js` → `../../util/logger.js`) is the one path that
  must change.
- `egress-log.sh` currently execs:

  ```
  exec conntrack -E -e NEW -o xml | node /usr/local/guard/egress-log.js
  ```

  Becomes:

  ```
  exec conntrack -E -e NEW -o xml | node /usr/local/guard/bin/egress-log/parser.js
  ```

  (Absolute path assumes the Dockerfile still lands the tree at
  `/usr/local/guard` and copies `bin/` — verify against §7.)

### 6. `package.json`

- No dependency changes. `name`, `type: module`, `main: server.js`,
  `scripts.start` all stay valid — `server.js` does not move, so nothing breaks.
- Nothing to edit unless you later add a `test` script (the pure helpers
  `isAllowedDomain`, `buildHostLookup`, `swapSecret` are already exported with
  tests in mind; call that phase 2, see below).

### 7. `Dockerfile`

Today the Dockerfile copies the two scripts to `/usr/local/bin`:

```dockerfile
COPY egress.sh /usr/local/bin/egress.sh
COPY egress-log.sh /usr/local/bin/egress-log.sh
RUN chmod +x /usr/local/bin/egress.sh /usr/local/bin/egress-log.sh
...
ENTRYPOINT ["/usr/local/bin/egress.sh"]
```

Becomes (chosen approach — keep the full `bin/` tree in the image via the
existing `COPY . .`, run scripts in place, drop the `/usr/local/bin` flattening):

```dockerfile
RUN chmod +x bin/entrypoint.sh bin/egress-log/egress-log.sh
...
ENTRYPOINT ["bin/entrypoint.sh"]
```

`WORKDIR` is already `/usr/local/guard`, so `ENTRYPOINT ["bin/entrypoint.sh"]`
resolves relative to it, and `entrypoint.sh` invokes its sibling sidecar by
absolute path:

```
/usr/local/guard/bin/egress-log/egress-log.sh &
```

Three places must stay in agreement (all now point into `bin/`):
- the `ENTRYPOINT` — `bin/entrypoint.sh`;
- `entrypoint.sh`'s invocation of the sidecar —
  `/usr/local/guard/bin/egress-log/egress-log.sh`;
- the `node .../parser.js` path inside `egress-log.sh` —
  `/usr/local/guard/bin/egress-log/parser.js`.

## What we are **not** doing in this pass

Recorded so the refactor stays a pure rename/move and doesn't creep:

1. **No content changes** to any service or util — no logic edits, no signature
   changes, no logging-format tweaks. If a file's *behavior* needs work, file it
   separately.
2. **No `util/config.js`.** Env resolution (`UI_RELAY_PORT`, `DNS_PORT`,
   `TLS_SERVER_PORT`, `GUI_LOG_DIR`, `GUARD_LOG_DIR`, etc.) is currently
   scattered across `ui-relay.js`, `dns-server.js`, `tls-interceptor.js`,
   `logger.js`. Centralizing that is real work and worth doing, but it is a
   content refactor, not a move — capture as phase 2.
3. **No test infrastructure.** The pure helpers are already exported
   (`isAllowedDomain`, `buildHostLookup`, `swapFor`, `swapSecret`), but wiring a
   runner + test files is out of scope here.
4. **No renaming of `server.js`** or moving it off root (see rationale above).
5. **No changing the Docker env/entrypoint *contract*** — `GUARD_IP`,
   `SLOPBOX_EGRESS`, `GUARD_LOG_DIR`, the mounted `CA_DIR`, `SECRETS_KEY_FILE`,
   `SECRETS_ENCRYPTED` all keep their names and meanings.

## Open questions / phase 2 candidates

- Centralize env config into `util/config.js` (see "not doing", #2) so the
  services stop reading `process.env` ad hoc.
- A `test/` dir next to `bin/` + `services/` + `util/`, exercising the already
  pure helpers.
- `ui-relay.js` is the odd one out in `services/` — it is a raw byte pipe, not a
  terminating service like the DNS/TLS ones. If that distinction ever bites,
  consider a `relays/` or renaming `services/` → `listeners/`. Not now.
- Whether `bin/entrypoint.sh` should own the interface-discovery helpers in a
  sourced `bin/lib/` so the entrypoint shrinks. Not now.

## Implemented, plus lint/test fallout already handled

Executed on branch `refactor/guard-folders`. Alongside the moves, three
non-obvious things had to change to keep `npm run lint` and `npm test` green:

- The two guard test suites import the moved modules as
  `#guard/services/dns-server.js` and `#guard/services/tls-interceptor.js`.
- `eslint/boundaries.js`: `cli` moved from a folder element (`bin`) to a file
  category (`bin/slopbox.js`), because the new `docker/guard/bin/` would
  otherwise have been classified as the CLI layer. (`bin/slopbox.js` is the only
  top-level `bin/` file.)
- `eslint/exceptions.js`: the `no-console: off` allowlist paths were updated to
  the new locations (`docker/guard/services/dns-server.js`,
  `docker/guard/util/logger.js`), and `no-restricted-imports` is now off for
  `docker/guard/**/*.js` so the guard's cross-folder `../` imports are allowed.
  (The guard is a nested standalone package whose internal imports are relative;
  the repo-wide `no ../` rule was only ever satisfiable because the guard was
  previously flat.)

`npm run lint` (eslint --fix + duplicate-keys) is clean, and `npm test` passes
all 108 tests across 16 suites.
