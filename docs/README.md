# slopbox documentation

This directory is the source for the user-facing docs at
[`slopbox.tech`](https://slopbox.tech). Each top-level `*.md` file here is one
page on the site, the way a single page in the BullMQ docs maps to one
`docs.bullmq.io` URL. Keep it that way: **top-level = a page; nested =
supporting material.**

> Throwaway agent-task specs and scratch notes live in [`specs/`](specs/) and
> are pruned before release. They are *not* site pages.

## Pages

### Overview

- **What is slopbox** — the root [`README.md`](../README.md) (landing page).
- **Trust model** — one-folder boundary, assumed-hostile agent, guarded egress.

### Concepts

- [**Guard**](guard.md) — the trusted broker: transparent TLS interceptor, egress
  routing, and secret handling in one service.
- [**Guard egress gateway**](guard-egress.md) — Layer-3 NAT routing + DNS
  forwarding; every outbound connection is a chokepoint.
- [**Network allowlist**](network-allowlist.md) — exact `host:port` exceptions
  when `network.egress: off`.
- [**Credential security**](credential-security.md) — how `slopbox setup`, Docker
  VM sharing, and key rotation actually keep secrets out of the agent's reach.

### Guide

- **Installation**
- **Quick start**
- **The CLI** — verb-first grammar: `up`, `down`, `status`, `reset`, `list`,
  `setup`.
- **Two modes** — repo mode (clone) vs dir mode (declared read-only copy).
- **Configuration** — `slopbox.yaml` and `.slopbox/config/local.yaml`.
- **Going to production** — known limits and roadmap.

## Structure

```
docs/
  README.md               # this index (the outline)
  guard.md                # page
  guard-egress.md         # page
  network-allowlist.md    # page
  credential-security.md  # page
  specs/                  # throwaway agent-task specs + scratch (not site pages)
    auth.md
    git.md
    output.md
    shell.md
    naming.md
    network-allowlist-remediation.md
    guard-secret-key-mount.md
    ideas/
```

## Conventions

- Top-level `.md` = a page that ships. Prefer flat files over deep nesting for
  things a reader should reach directly.
- Specs (agent implementation contracts) go in `specs/` and are disposable once
  the work lands; delete them at release time.
- Link to other pages with relative paths, not absolute URLs, so the tree can be
  rendered from the repo.
