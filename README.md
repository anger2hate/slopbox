# slopbox

<div align="center">
  <p><strong>Keep the slop in the box.</strong></p>
  <p>Security and autonomy for local coding agents.</p>
  <p>
    <a href="https://slopbox.tech">Website</a> ·
    <a href="https://slopbox.tech/docs">Documentation</a> ·
    <a href="#quick-start">Quick start</a>
  </p>
</div>

`slopbox` gives a dsh coding agent a dedicated Docker workspace, scoped to the folder
you choose. Let the agent work autonomously without handing it the rest of your
projects or your real API keys.

## Quick start

> **Prerequisites:** Node.js with `npx`, plus Docker installed and running.

```bash
# Configure your model providers and credentials.
npx slopbox setup

# Start an agent for your repository.
cd ~/your-repo
npx slopbox up
```

`up` prints the local agent UI URL and opens it in your browser when running
interactively. Run the same command again to resume the existing box.

## Why slopbox?

| | |
| --- | --- |
| **Scoped workspaces** | Expose the folder you choose—not your whole home directory. |
| **Container isolation** | Run the agent in a dedicated Docker environment. |
| **Protected credentials** | Keep real model-provider keys with a separate, trusted guard instead of sending them to the agent. |
| **Controlled networking** | Route agent traffic through a guard, with general egress disabled by default. |
| **No Docker authoring** | Let slopbox generate the container configuration, networks, and mounts for you. |

## Everyday commands

| Command | Purpose |
| --- | --- |
| `npx slopbox status` | Show the session, workspace, and configuration. |
| `npx slopbox logs --follow` | Follow the running agent's output. |
| `npx slopbox shell` | Open a shell inside the agent container. |
| `npx slopbox down` | Stop the agent. |
| `npx slopbox list` | List the boxes on this machine. |
| `npx slopbox reset` | Remove the current box and its slopbox store. |

Run `npx slopbox --help` or `npx slopbox <command> --help` for all options.

## Documentation

This README is just the overview. **The full guides live at
[slopbox.tech/docs](https://slopbox.tech/docs)**, including configuration,
workspace modes, credential security, and networking.

## Development

```bash
npm install
npm test
npm run lint
```

## License

[MIT](LICENSE) © 2026 Brad Carleton
