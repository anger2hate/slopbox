<div align="center">
# slopbox
**Keep the slop in the box.** · *Assume a hostile runtime for local coding agents. Security + autonomy in one command.*
[Website](https://slopbox.tech) · [Documentation](https://slopbox.tech/docs) · [Quick start](#quick-start)
</div>

> **Preview release.** Slopbox is young and opinionated — most importantly, it
> does **not** run on Docker Desktop. See
> [Requirements & limitations](https://slopbox.tech/docs/getting-started#requirements--limitations).

---

## What is Slopbox?
Slopbox is an on-demand isolation layer for AI coding agents. Point it at a
directory and it mounts that folder into an isolated Docker container with a
sandboxed agent that can read, reason about, and edit it — without exposing the
rest of your machine, your SSH keys, or your API keys.

Unlike an all-access agent running on your laptop, Slopbox assumes the agent is
**hostile by default**: the agent touches only the folder you give it, and every
real credential is held by a separate trusted broker it can never see.

## Quick start

**Prerequisites:** a supported Docker runtime (native Linux Docker Engine, or
Colima — **not** Docker Desktop), plus `git`, `openssl`, and Node.js with `npx`.
```bash
# Add your model endpoints and credentials.
npx slopbox setup
# Head to your repo and start an isolated agent.
cd ~/your-repo
npx slopbox up
```

`slopbox up` provisions a managed workdir and prints the local agent UI URL, opening it
in your browser when run interactively. Run the same command again to resume the
existing box.

## Why Slopbox?
| Feature | Description |
| --- | --- |
| **Scoped workspaces** | Expose the folder you choose — not your whole home directory. |
| **Hostile-by-default agent** | The agent can't reach your SSH keys, API keys, or the host. |
| **Protected credentials** | Real keys live with a separate trusted guard; the agent only sees placeholders. |
| **Default-deny networking** | Agent traffic routes through the guard, with general egress off by default. |
| **No Docker authoring** | Slopbox generates the Dockerfile, network, and mounts for you. |

## Everyday commands
| Command | Purpose |
| --- | --- |
| `npx slopbox status` | Show a box's effective configuration and running state. |
| `npx slopbox logs --follow` | Follow the agent's output. |
| `npx slopbox shell` | Open a shell in the agent container. |
| `npx slopbox git <args>` | Run git in the box's managed workdir. |
| `npx slopbox down` | Stop the box, preserving its store. |
| `npx slopbox list` | List the boxes on this machine. |
| `npx slopbox reset` | Delete the current box's store (destructive — no confirmation). |
Run `npx slopbox --help` or `npx slopbox <command> --help` for every option.

## Documentation
The full guides — configuration, workspace
modes, credential security, networking, and the CLI reference — live at
[slopbox.tech/docs](https://slopbox.tech/docs). Start with
[Getting Started](https://slopbox.tech/docs/getting-started).

## Development

```bash
npm install
npm test
npm run lint
```

## License
[MIT](LICENSE) © 2026 Brad Carleton