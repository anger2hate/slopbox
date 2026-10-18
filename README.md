# slopbox

Give a folder to a sandboxed AI agent.

`slopbox` mounts a directory into an isolated container and drops in an agent
that can read it, reason about it, and work on it — without giving that agent
access to the rest of your machine, your credentials, or your API keys.

```sh
slopbox /data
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
slopbox start /data
```

`slopbox` detects that `/data` is a plain directory (not a git repository) and
starts an agent with access to *only* that directory.

**Run an agent on a code repository:**

```sh
slopbox start ~/my-repo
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
the path you passed?**

- `slopbox start /data` → no `.git` → **dir mode**.
- `slopbox start ~/repo` → `.git` is right there → **repo mode**.
- `slopbox start ~/repo/src` → `.git` is *one level up*, **not** in `src/` → **dir mode**.

`slopbox` never walks up the tree to look for a repository. This is deliberate:
the directory you name is the exact boundary of what gets exposed. If you want
the whole repo, point at the repo root (`slopbox ~/repo`).

Every session prints which mode was chosen and exactly what got mounted, so
there is no ambiguity about what the agent can reach:

```
slopbox start /data
  → dir mode — mounting /data directly (read + write)

slopbox start ~/repo
  → repo mode — working on a clone at ~/repo/.slopbox/repo
```

---

## The CLI

`slopbox` uses a git-like, verb-first grammar. Verbs take an optional path and
default to the current working directory.

```sh
slopbox [path]          # start the agent (resume if one already exists)
slopbox status [path]   # show the session, mode, mounted scope, and config
slopbox logs   [path]   # tail the agent's output
slopbox stop   [path]   # stop the agent
slopbox rm     [path]   # delete the agent and its session
slopbox list            # list all boxes on this machine
```

### `slopbox [path]` is the launch shortcut

`slopbox` with no verb is the one path-first command. If the first argument is
a known verb (`status`, `logs`, `stop`, `rm`, `list`), it is treated as a verb;
anything else is treated as a path to launch.

```sh
slopbox /data            # launch an agent on /data
slopbox status /data     # check on that agent
slopbox stop   /data     # stop it
```

### One path → one agent

A box is keyed by the path you gave. Run `slopbox /data` again and you get the
*same* agent back, resumed — not a new one. `slopbox list` shows every box on
the machine; `slopbox rm` removes one for good.

The path is normalized before it is used as the key, so `slopbox /data` and
`slopbox /var/../data` refer to the same box.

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

mount:
  read_only: false        # expose the directory without write access
  ignore: []              # paths the agent cannot read

# (proxyguard integration will slot in here later)
# proxy:
#   allow: []
```

**Defaults are safe and zero-config.** If there is no `config.yml`, the agent
gets the directory (dir mode) or a clone (repo mode), with sensible defaults.
You only write a `config.yml` when you want to sharpen the behavior.

### 2. Session state — `.slopbox/repo` (repo mode)

In repo mode, the agent's working clone lives at `path/.slopbox/repo`. This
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
