# slopbox

On demand, secure, agent containerization / isolation.

`slopbox` mounts any repo or directory on your host machine into an isolated container and drops in an agent
that can read it, reason about it, and work on it — without giving that agent
access to the rest of your machine, your credentials, or your API keys.

```sh
cd ~/repo
slopbox up
```

That's it. No config, no flags, no Docker knowledge required. For the common
cases, `slopbox` is a one-liner.

---

## Installation

> Coming soon. `slopbox` will ship as a single binary:
>
> ```sh
> brew install slopbox            # macOS
> curl -fsSL https://install.slopbox.sh | sh   # anywhere
> ```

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

  what would be copied ....... 3,412 files, 214MiB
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
slopbox up           # start the agent (resume if one already exists)
slopbox down         # tear down the agent
slopbox status          # show the session, mode, mounted scope, and config
slopbox logs            # tail the agent's output
slopbox clear  [scope]  # remove the agent and all of the slopbox store for the box
                        #   scope: 'docker', 'workdir', or omit for everything
slopbox list            # list all boxes on this machine
```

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
config (`slopbox.yaml` and `.slopbox/config.yaml`) — untouched, so you can clean up
one part without losing your configuration.

### One path → one agent

A box is keyed by the path you gave. Run `slopbox up --path /data` again and
you get the *same* agent back, resumed — not a new one. `slopbox list` shows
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
      mounts/<name>/      # extra mounts (only when declared in config.yaml)
      config.yaml          # box config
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
`~/.ssh`, `~/.aws`, shell history, or other projects (see `docs/colima.md`).

### 1. Configuration — `slopbox.yaml`

The canonical, repo-committed config file is `<box>/slopbox.yaml`: the `slopbox`
equivalent of a Dockerfile (committed, reviewable, CI-visible, travels with the
project) — the CLI stays small, and the meaning lives in the file. A private layer
at `<box>/.slopbox/config.yaml` still exists for things you don't want in the repo
(personal mounts, private endpoint tables, credential paths). Both are optional, and
the effective config is `slopbox.yaml` deep-merged over `.slopbox/config.yaml`: tables
merge key-by-key, lists and scalars replace wholesale, and on any conflict the root
file wins. Both files are human-authored — the runner never writes config.

```yaml
# slopbox.yaml
workdir:
  mode: dir | repo          # optional — default: auto-detect from the path
  read_only: false          # optional — default follows mode (repo: writable, dir: read-only)

runtime: node:22          # optional — image/runtime hint for the agent

network:
  egress: on              # on (default) | off — whether the agent may reach the
                          #   network; off blocks everything except the guard and
                          #   api_proxy hosts. See docs/network-egress.md.

# network:                # optional — override the auto-derived subnet (planned)
#   subnet: 10.50.0.0/24  #   pin the box's internal network to avoid a conflict

mounts:                   # optional — additional paths exposed to the agent
  - host: ~/data          #   host path (~ expanded); omit for a scratch mount
    agent: /data          #   container path within the agent (absolute; required)
                          #   mode & read_only default like the workdir's
                          # a scratch mount (no host) sets `agent` only — mode/read_only are a validation error

# Declare upstream LLM services whose real credentials the guard swaps in
# transparently (the agent holds `proxy_secret`; the guard replaces it with the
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
    proxy_secret: this-is-fake
```

> **Networking note (planned).** Each box's internal network is derived
> deterministically from its path, so boxes work side by side without
> configuration. This is best-effort: in rare cases the derived subnet can
> collide with another network on the host. A future `network.subnet` override
> will let you pin an explicit subnet in `slopbox.yaml` to resolve such a conflict
> yourself.

**Defaults are safe and zero-config.** If there is no `slopbox.yaml` (and no hidden
`.slopbox/config.yaml`), the agent gets a read-only synced copy (dir mode) or a clone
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