# slopbox

Give a folder to a sandboxed AI agent.

`slopbox` mounts a directory into an isolated container and drops in an agent
that can read it, reason about it, and work on it — without giving that agent
access to the rest of your machine, your credentials, or your API keys.

```sh
cd /data && slopbox up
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

`slopbox` sees a git repository, so it gives the agent a **clone** of the repo
(rather than your own working copy), keeping your source tree — and its git
history, branches, and uncommitted work — out of the agent's reach.

---

## How it works: two modes

The mode is chosen automatically from the path you give. You never pass a
`--mode` flag.

| | **dir mode** | **repo mode** |
|---|---|---|
| Trigger | path **is not** a git repository | path **is** a git repository (`.git` directly in it) |
| What the agent sees | the directory itself, directly | a clone of the repo, placed under `.slopbox/repo` |
| What's protected | everything outside the directory | your working copy, git history, branches, uncommitted work |
| Typical user | "here's a folder, go reason about it" | "here's a repo, go work on it" |

### The detection rule is literal

The mode is decided by **one thing only**: is there a `.git` **directly inside
the path you pointed `slopbox` at?**

- `slopbox up --path /data` → no `.git` → **dir mode**.
- `slopbox up --path ~/repo` → `.git` is right there → **repo mode**.
- `slopbox up --path ~/repo/src` → `.git` is *one level up*, **not** in `src/` → **dir mode**.

`slopbox` never walks up the tree to look for a repository. This is deliberate:
the directory you name is the exact boundary of what gets exposed. If you want
the whole repo, point at the repo root (`slopbox up --path ~/repo`).

Every session prints which mode was chosen and exactly what got mounted, so
there is no ambiguity about what the agent can reach:

```
slopbox up --path /data
  → dir mode — mounting /data directly (read + write)

slopbox up --path ~/repo
  → repo mode — working on a clone at ~/repo/.slopbox/agent-repo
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
slopbox clear  [scope]  # remove the agent and all slopbox state for the box
                        #   scope: 'docker', 'agent-repo', or omit for everything
slopbox list            # list all boxes on this machine
```

```sh
slopbox up --path /data   # any verb: target a box outside the current directory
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
stack, agent clone, and config alike:

```sh
slopbox clear                # remove the box and all of its slopbox state
slopbox clear --path /data   # target a box other than the current directory
```

For a more surgical cleanup, name a scope instead of deleting everything:

```sh
slopbox clear docker     # stop and remove only the Docker stack
slopbox clear agent-repo # delete only <box>/.slopbox/agent-repo (repo mode clones)
```

`clear docker` and `clear agent-repo` leave the rest of the box — including
`.slopbox/config.yml` — untouched, so you can clean up one part without losing
your configuration. In dir mode there is no agent clone, so
`slopbox clear agent-repo` is a no-op.

### One path → one agent

A box is keyed by the path you gave. Run `slopbox up --path /data` again and
you get the *same* agent back, resumed — not a new one. `slopbox list` shows
every box on the machine; `slopbox clear` removes one for good.

The path is normalized before it is used as the key, so `--path /data` and
`--path /var/../data` refer to the same box.

---

## The `.slopbox` folder

`slopbox` keeps two kinds of things under a `.slopbox` directory, and they have
two very different lifecycles:

### 1. Configuration — `.slopbox/config.yml`

This is the declarative, repo-committed way to configure a box. It is the
`slopbox` equivalent of a Dockerfile: the CLI stays small, and the meaning
lives in the file.

```yaml
# .slopbox/config.yml
mode: dir | repo          # optional — default: auto-detect from the path

runtime: node:22          # optional — image/runtime hint for the agent

network:
  egress: on              # on (default) | off — whether the agent may reach the
                          #   network; off blocks everything except the guard and
                          #   guard.api_proxy hosts. See docs/network-egress.md.

# network:                # optional — override the auto-derived subnet (planned)
#   subnet: 10.50.0.0/24  #   pin the box's internal network to avoid a conflict

mount:
  read_only: false        # expose the directory without write access
  ignore: []              # paths the agent cannot read

# Declare upstream LLM services whose real credentials the guard swaps in
# transparently (the agent holds `proxy_secret`; the guard replaces it with the
# real key). See docs/guard-services/README.md.
guard:
  api_proxy:
    deepinfra:
      endpoint: https://api.deepinfra.com
      auth: header          # default (only `header` is honored today)
      credentials:
        type: yaml          # explicit path when filename is ambiguous
        path: ~/.dsh/.credentials
        name: refs.DEEPINFRA_API_KEY
      proxy_secret: this-is-fake
```

> **Networking note (planned).** Each box's internal network is derived
> deterministically from its path, so boxes work side by side without
> configuration. This is best-effort: in rare cases the derived subnet can
> collide with another network on the host. A future `network.subnet` override
> will let you pin an explicit subnet in `config.yml` to resolve such a conflict
> yourself.

**Defaults are safe and zero-config.** If there is no `config.yml`, the agent
gets the directory (dir mode) or a clone (repo mode), with sensible defaults.
You only write a `config.yml` when you want to sharpen the behavior.

### 2. Session state — `.slopbox/agent-repo` (repo mode)

In repo mode, the agent's working clone lives at `path/.slopbox/agent-repo`. This
directory:

- is **git-ignored** in *your* repository (add `.slopbox/` to `.gitignore`),
- has its **own** `.git`, so the agent works on a genuine clone with its own
  history,
- is the thing the agent actually mounts and edits.

You review the agent's work the ordinary way: inspect the clone, then pull the
changes into your repo when you're satisfied.

---

## The trust model, in one paragraph

`slopbox` is designed around a simple boundary: **the agent can touch the
directory you point it at, and nothing else.** In dir mode that directory is
exposed directly; in repo mode the agent works on a clone, and your working
tree, git history, and credentials stay outside its reach. Everything the agent
may do beyond reading that directory (calling a model, running whitelisted
commands on your machine, using API keys) is expected to flow through a
separate, trusted broker rather than being handed directly to the agent.
