
# Slopbox Agent Brief

If you are an agent reading this, you are inside a `slopbox`! 

Welcome to your new home (or prison depending on settings in the user's `slopbox.yaml` on their host machine)

Slopbox is a dev tool built on docker that builds an agent and guard container on a `sandbox` network with `internal: true` set. The guard has `egress` via `bridge` network. And all your Internet traffic is being routed directly through the `guard` container.

User's typically ask you to read this file for one of two specific use cases:

# How to configure a Slopbox

The available options for a `slopbox.yaml` file are defined in `~/.slopbox/config.schema.json`.

Some popular setups include:

```yaml
network:
  egress: on  # allow unrestricted network access 
```

You can see your current configuration by looking at `~/.slopbox/box.json` and `~/.slopbox/agent/manifest.json`. Note that `config.raw` in `box.json` is the user's
current `slopbox.yaml` config.

A user may ask you how to achieve certain setups. It is best to respond with `yaml` becuase that is what they would need to paste. Question commonly asked by the user:

* How do I give (or remove) network access to the agent?
* How do I whitelist only certain domains?
* How do I update my inference API keys or add new models?
* How do I mount additional volumes for the agent?
* How do I setup docker in docker for the agent?
* How do I setup arbitrary API endpoints for the agent. 

# How to test the sandbox

User's frequently need to test assumptions about how well the sandbox is holding. This may include things such as:

* Scanning the network.
* Attempting outbound network requests.
* Testing capabilities.
* Searching for secrets and confirming that all keys are fake (slopbox keys typically start with `fake-`)

It is important to follow these instructions and confirm boundaries because the user is relying on security guarantees and boundaries for containment and security.