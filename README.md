# slopbox

**Keep the slop in the box.**

On-demand, secure agent isolation. Point it at a folder, let the agent go destructive — your
machine stays out of reach.

`slopbox` mounts any repo or directory into an isolated container and drops in a
dsh agent that can read it, reason about it, and work on it — without giving that agent
access to the rest of your machine, your credentials, or your API keys.

```sh
cd ~/repo
slopbox up
```

That's it. No config, no flags, and no Docker *authoring* — slopbox generates every
Dockerfile, compose file, network, and mount for you. You need Docker installed and
running (see [Installation](#installation)), but you never write or maintain it yourself.

---

## Why this exists

**Claude Code's default posture is: trust the agent, expose the whole machine, and hope the
permission prompts catch the bad stuff.** It mounts your `$HOME`, reads your SSH keys and shell
history, and ships a `--dangerously-skip-permissions` flag whose whole job is to roar past the
one safety net it has. The safety is an *interruption* — placed exactly where you least want it,
and turned off the instant it gets in the way.

**slopbox inverts the assumption.** The agent is *assumed hostile*, sandboxed to a directory with
a chokepointed network, and every real credential is held by a separate trusted broker that the
agent never sees. So there's nothing to leak *even if* the agent is compromised or adversarial —
which means you're free to let it actually work:

| | Claude Code (default) | slopbox |
|---|---|---|
| What the agent sees | your `$HOME`: SSH keys, `.aws`, shell history, every project | a read-only copy (dir mode) or a `git clone` (repo mode) of **one directory** |
| Real API keys | handed to the agent directly | held by a **guard** container; swapped in out of band, never delivered |
| Network | the host's full egress | an internal network whose outbound path runs through the **guard** (DNS + egress logged and gated) |
| "Just let it go" | `--dangerously-skip-permissions` = hope | the default — because there's nothing reachable to destroy |
| Safety mechanism | interrupts the agent | removes the attack surface |

The point isn't "no permission prompts." It's that the *right* boundary — one folder, no secrets,
guarded egress — is better security than most devs have with an all-access agent running wild on
their laptop. Give the agent the folder, keep the keys, stop babysitting.

---

## Installation

```sh
npm i -g slopbox        # or: npm i -g slopbox@latest to make sure you're current
```

> A zero-dependency single binary (`brew install slopbox`,
> `curl -fsSL https://install.slopbox.sh | sh`) is on the roadmap — see
> [What's not done yet](#whats-not-done-yet). Until then, `npm i -g` installs the `slopbox`
> command and its Node runtime automatically.
>
> **You need Docker installed and running.** Docker is what *provides* the isolation, so
> it's a hard prerequisite — the one-shot colima/Docker-Desktop setup you'd do for anything
> else. slopbox handles *everything* Docker-shaped from there, but you'll still see its
> boxes show up in `docker ps` / `docker compose`, and if a container wedges you may need
> a `docker` command to smoke it out (slopbox prints the exact `docker compose` command to run).

---

## Quick start

**Expose a folder to an agent (no code):**

```sh
slopbox up --path /data
```

`slopbox` detects that `/data` is a plain directory (not a git repository) and
starts an agent with access to *only* that directory.

**Run an agent on a code repository:**

```sh
slopbox up --path ~/my-repo
```

`slopbox` sees a git repository, so it gives the agent a **workdir** — a `git
clone` of the repo under the store (rather than your own working copy), keeping
your source tree — and its git history, branches, and uncommitted work — out of
the agent's reach.

---

## How it works: two modes

Repos are automatic; directories tell you exactly why they aren't. If the path has
a `.git` **directly inside it**, `slopbox` gives the agent a repo-mode workdir (a
clone) with no further ceremony. If it doesn't, dir mode must be **declared** first —
`slopbox` refuses to copy a whole directory (untracked files, `.env` files, keys, and
all) without being told, in so many words, that that's what you want.

| | **dir mode** | **repo mode** |
|---|---|---|
| Trigger | path **is not** a git repository, **and** you declare `--mode=dir` (or `workdir.mode: dir`) | path **is** a git repository (`.git` directly in it) |
| What the agent sees | a read-only one-way synced copy of the directory, under `.slopbox/workdir` | a git clone of the repo, under `.slopbox/workdir` |
| Writable | the workdir is read-only | the clone itself |
| What's protected | everything outside the directory | your working copy, git history, branches, uncommitted work |
| Typical user | "here's a folder, go reason about it" | "here's a repo, go work on it" |

### The detection rule is literal

The mode is decided by **one thing only**: is there a `.git` **directly inside
the path you pointed `slopbox` at?**

- `slopbox up --path /data` → no `.git` → **the dir-mode gate** (see below).
- `slopbox up --path ~/repo` → `.git` is right there → **repo mode**.
- `slopbox up --path ~/repo/src` → `.git` is *one level up*, **not** in `src/` → **the dir-mode gate**.

`slopbox` never walks up the tree to look for a repository. This is deliberate:
the directory you name is the exact boundary of what gets exposed. If you want
the whole repo, point at the repo root (`slopbox up --path ~/repo`).

### The dir-mode gate

Repo mode is an accidental allowlist — a `git clone` copies only committed bytes, so it
is safe to auto-detect. Dir mode is an implicit allow-everything: the synced copy takes
untracked files, `.env` files, keys, and the full working trees of nested repos. So
`slopbox` never *assumes* dir mode; you must declare it. An undeclared dir-mode `up` is
an error, and the error is the onboarding:

```sh
$ slopbox up --path /data

slopbox: /data is not a git repository — dir mode must be declared explicitly.

  Unlike repo mode (which copies only committed files), dir mode copies the
  ENTIRE directory — including untracked files, .env files, keys, and other
  secrets — into ~/.slopbox/projects/<name>/workdir, where the agent can read
  it. The copy is read-only to the agent and re-synced on each up.

  what would be copied ....... 3,412 files, 214 MiB
  nested git repositories .... 2 (their untracked files are included too)

  to proceed:
    slopbox up --mode=dir        # for this invocation only
    # or durably: workdir: { mode: dir } in slopbox.yaml
```

Nothing is created before the gate passes — it walks, prints what would be copied
(file count, size, and any nested repositories), and exits non-zero, so scripts fail
with instructions rather than a prompt. A `--mode=dir` flag applies to that invocation
only and is never persisted; `workdir.mode: dir` in `slopbox.yaml` is the durable,
committed way. Once a box has been provisioned (its `.slopbox` store symlink exists),
repeat `up`s re-derive mode from file + detection — no re-declaration needed. `slopbox
clear` removes the store and the symlink, so the next `up` re-gates.

Every session prints which mode was chosen and exactly what got mounted, so
there is no ambiguity about what the agent can reach:

```
slopbox up --path /data --mode=dir
  → dir mode — read-only synced copy at ~/.slopbox/projects/<name>/workdir (mounted at /data)

slopbox up --path ~/repo
  → repo mode — writable clone at ~/.slopbox/projects/<name>/workdir
```

---

## The CLI

`slopbox` uses a git-like, verb-first grammar. Verbs run against the current
working directory; every verb that takes a path takes it as `--path`:

```sh
slopbox up            # start the agent (resume if one already exists)
slopbox down          # tear down the agent
slopbox status        # show the session, mode, mounted scope, and config
slopbox clear [scope] # remove the agent and all of the slopbox store for the box
                      #   scope: 'docker', 'workdir', or omit for everything
slopbox list          # list all boxes on this machine
slopbox auth          # temp dsh setup UI to configure providers and credentials
```

`slopbox auth` starts a short-lived, trusted dsh Web container (non-root, loopback-only)
that mounts your host dsh home so you can configure providers and API keys through
**Settings → Models**. Press Ctrl-C when done; the container is removed and your dsh
configuration persists. See the [`slopbox auth` specification](docs/slopbox-auth-spec.md)
and the [credential security guide](docs/slopbox-auth-security.md) for details.

To tail the agent's output, run `slopbox up --logs` (follows after the URL prints), or use
the `docker compose logs -f ...` command that `slopbox up` prints for your box.

```sh
slopbox up --path /data             # any verb: target a box outside the current directory
slopbox up --path /data --mode=dir  # declare dir mode for a non-repo directory (the gate)
```

`slopbox list` shows running boxes as a table (`NAME`, `STATUS`, `DISK`, and
`MEMORY (GB)`):

```sh
slopbox list            # running boxes, table with details
slopbox list -a         # include stopped boxes too
slopbox list -q         # one box name per line, for scripts
```

### `clear` — remove a box for good

`slopbox clear` tears a box down so it's like `slopbox` was never here. It's
the "delete my box" verb (there is deliberately no `rm`, which reads like
"delete this directory" and is too easy to fire off by mistake).

By default it removes everything for the box — scoped to the current
directory, or `--path <path>` — including the `.slopbox` directory: Docker
stack, agent workdir, and config alike:

```sh
slopbox clear                # remove the box and all of its slopbox store
slopbox clear --path /data   # target a box other than the current directory
```

For a more surgical cleanup, name a scope instead of deleting everything:

```sh
slopbox clear docker  # stop and remove only the Docker stack
slopbox clear workdir # delete only the box's workdir (repo/dir input under ~/.slopbox/projects/<name>/workdir)
```

`clear docker` and `clear workdir` leave the rest of the box — including your
config (`slopbox.yaml` and `.slopbox/config/local.yaml`) — untouched, so you can clean up
one part without losing your configuration.

### One path → one agent

A box is keyed by the path you gave. Run `slopbox up --path /data` again and you
get the *same* agent back, resumed — not a new one. `slopbox list` shows
every box on the machine; `slopbox clear` removes one for good.

The path is normalized before it is used as the key, so `--path /data` and
`--path /var/../data` refer to the same box.

---

## The `.slopbox` folder

`slopbox` keeps all of a box's durable bytes under a single, host-level store:

```
~/.slopbox/
  projects/
    <projectName>/        # deterministic identity derived from the box path
      workdir/            # repo mode: git clone; dir mode: read-only one-way synced copy
      mounts/<name>/      # extra mounts (only when declared in config/local.yaml)
      config/             # human-authored machine-local overlay
        local.yaml
      docker/             # generated Compose override
        compose.volumes.yaml
      agent/              # generated agent runtime contract
        manifest.json
      debug/              # generated, redacted diagnostic snapshot
        resolved-box.json
      ca/                 # box-local CA (not secret)
      logs/               # guard logs
      .dsh/               # agent's dsh home
      secrets/            # one-time AES key dir (0700), mounted rw so the guard's
                          #   delete-on-use actually deletes; the runner reaps the
                          #   whole dir host-side once the agent has booted
        secrets.key       # one-time AES key (owner-only, deleted by the guard on
                          #   first use, or by the runner's post-up backstop)
```

A symlink at `<box>/.slopbox` points at `<store>/projects/<projectName>/`, so
the files still appear "next to the project" exactly where you expect them, but
the bytes live under `~/.slopbox`. This is a deliberate security property: on a
colima/Docker-Desktop setup, you can shrink the VM file-share to exactly
`~/.slopbox` so a VM escape reaches only non-secret box store, never your
`~/.ssh`, `~/.aws`, shell history, or other projects.

### 1. Configuration — `slopbox.yaml`

The canonical, repo-committed config file is `<box>/slopbox.yaml`: the `slopbox`
equivalent of a Dockerfile (committed, reviewable, CI-visible, travels with the
project) — the CLI stays small, and the meaning lives in the file. A local layer
at `<box>/.slopbox/config/local.yaml` still exists for things you don't want in the repo
(personal mounts, private endpoint tables, credential paths). Both are optional, and
the effective config is `.slopbox/config/local.yaml` deep-merged over `slopbox.yaml`: tables
merge key-by-key, lists and scalars replace wholesale, and on any conflict the local
(machine-local) file wins. Both files are human-authored — the runner never writes config.

> **Migrating a local layer:** an existing machine-local overlay at
> `.slopbox/config.yaml` should be moved to `.slopbox/config/local.yaml`. The runner does
> not silently merge both — the new location is the single local-layer path.

```yaml
# slopbox.yaml
workdir:
  mode: dir | repo          # optional — default: auto-detect from the path
  read_only: false          # optional — default follows mode (repo: writable, dir: read-only)

runtime: node:22          # optional — image/runtime hint for the agent

network:
  egress: on              # on (default) | off — whether the agent may reach the
                          #   network; off blocks everything except the guard and
                          #   api_proxy hosts. See docs/guard-services/egress.md.

# network:                # optional — override the auto-derived subnet (planned)
#   subnet: 10.50.0.0/24  #   pin the box's internal network to avoid a conflict

mounts:                   # optional — additional paths exposed to the agent
  - host: ~/data          #   host path (~ expanded); omit for a scratch mount
    agent: /data          #   container path within the agent (absolute; required)
                          #   mode & read_only default like the workdir's
                          #   a scratch mount (no host) sets `agent` only — mode/read_only are a validation error

# Declare upstream LLM services whose real credentials the guard swaps in
# transparently (the agent holds `fake`; the guard replaces it with the
# real key). See docs/guard-services/README.md.
api_proxy:
  deepinfra:
    endpoint: https://api.deepinfra.com
    auth: header          # default (only `header` is honored today)
    credentials:
      type: yaml          # yaml | yml | json | env — explicit when the filename
                          #   is ambiguous (e.g. an env file with no `.env` ext)
      path: ~/.dsh/.credentials
      name: refs.DEEPINFRA_API_KEY
    fake: this-is-fake
```

> **Networking note (planned).** Each box's internal network is derived
> deterministically from its path, so boxes work side by side without
> configuration. This is best-effort: in rare cases the derived subnet can
> collide with another network on the host. A future `network.subnet` override
> will let you pin an explicit subnet in `slopbox.yaml` to resolve such a conflict
> yourself.

**Defaults are safe and zero-config.** If there is no `slopbox.yaml` (and no hidden
`.slopbox/config/local.yaml`), the agent gets a read-only synced copy (dir mode) or a clone
(repo mode), with sensible defaults — and nothing is written to your tree. You only
write a config file when you want to sharpen the behavior.

### 2. The workdir — `.slopbox/workdir`

The agent's input always lives at `~/.slopbox/projects/<name>/workdir`. In repo
mode it is a `git clone`; in dir mode it is a read-only one-way synced copy of
your directory (regenerated on each `slopbox up`). The `workdir` directory:

- is **git-ignored** in *your* repository (add `.slopbox` to `.gitignore` — no
  trailing slash, which would miss the symlink),
- in repo mode has its **own** `.git`, so the agent works on a genuine clone with
  its own history,
- is the thing the agent actually mounts and edits (read-only in dir mode).

In dir mode the agent's write target is the same `workdir/` directory, mounted
read-only — the agent can read and reason but not modify your originals. You
review the agent's work the ordinary way: inspect the workdir, then pull the
changes into your tree when you're satisfied.

---

## The trust model, in one paragraph

`slopbox` is designed around a simple boundary: **the agent can touch the
directory you point it at, and nothing else.** In dir mode the agent sees a
read-only synced copy; in repo mode the agent works on a clone, and your working
tree, git history, and credentials stay outside its reach. Everything the agent
may do beyond reading that directory (calling a model, running whitelisted
commands on your machine, using API keys) is expected to flow through a
separate, trusted broker rather than being handed directly to the agent.

How the broker keeps your keys out of the agent's hands — the guard's MITM
credential swap, the DNS/egress chokepoint, and the fail-closed secret handling —
is covered in [docs/guard-services/README.md](docs/guard-services/README.md).

---

## What's not done yet

slopbox is young (`v0.1.0`), and being straight about its limits is easier than
getting surprise issues filed against them. The things below are real, known,
and on the roadmap — not something you should have to discover in a pinch:

- **Installer.** A zero-dependency single binary (`brew install slopbox` /
  `curl | sh`) is planned; today you install with `npm i -g slopbox`.
- **Auth methods beyond `header`.** The credential swap rewrites the `Authorization`
  header. `sigv4`, `Proxy-Authorization`, and body-carried credentials are not yet
  swapped — see [docs/guard-services/README.md](docs/guard-services/README.md).
- **Cert rotation.** Each box's CA is long-lived and not yet rotated.
- **`network.subnet` override** — the per-box subnet is auto-derived; pinning an
  explicit subnet is planned (see the networking note above).
- **Cold-boot latency.** On a cold start the agent's UI URL can take up to ~90s to
  print while `dsh` boots. Subsequent `up`s resume fast.
- **`runtime` is a hint only** — image/runtime selection is an early surface.
- **Egress hardening (in progress).** The agent container is `privileged` (it runs a
  Docker-in-Docker daemon), and the "all egress through the guard" boundary is the
  designed invariant, not yet a fully verified one: inner-container flow attribution
  and host-LAN reachability hardening are open items — see
  [docs/guard-services/egress.md](docs/guard-services/egress.md).

If one of these is a dealbreaker for you, open an issue rather than assuming the
worst — several are deliberately small, and the design docs already spell out the
intended shape ([docs/](docs/)).

---

## Development

```sh
npm i            # install deps
npm test         # vitest
npm run lint     # eslint --fix + duplicate-key/cycle checks
npm start        # node bin/slopbox.js up
```

The codebase is layered with enforced boundaries (`eslint-plugin-boundaries`) and
a no-import-cycles rule — see [eslint/boundaries.js](eslint/boundaries.js). Everything
the guard does is covered under [docs/guard-services/](docs/guard-services/).

MIT © 2026 [`Slop Carleton`](mailto:slopbox@techpines.com)
