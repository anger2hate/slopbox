# Further Ideas

Exploratory notes on two ideas beyond the concrete plan in `docs/NEXT-STEPS.md`.
These are blue-sky / design-spike items — not yet scoped into a work stream.
Each idea is stated, then worked through the implications honestly (including
the parts that give me pause), so they're ready to promote into the plan later
if they hold up.

---

## Idea 1 — mount the top-level repo (config + everything) into the guard

Today the guard is hermetic: it's built from `docker/guard/` and knows nothing
about the box's project except what the runner injects as `SLOPBOX_*` env vars.
The `.slopbox/config.yml` the user writes lives in the box, and the agent
container sees it (the box is mounted there) — but the **guard currently does
not**.

The idea: mount the exact top-level repo — including `.slopbox/config.yml` and
whatever the box's root contains — into the guard container, so the guard can
read config directly instead of having it marshalled through env vars by the
runner.

### What this would unlock

- **Single source of truth for policy.** The guard reads `.slopbox/config.yml`
  itself — the same file the user intends as the declarative control plane —
  rather than the runner translating config → env vars → guard. The
  `proxy.allow` and (future) tool allow-lists would be read straight from the
  file the user already edits.
- **Routing table by model id doesn't need to be baked into the image.** Under
  the Option A router, the guard needs a model→provider map; if it can read the
  repo's config/patch, that map lives where the models are already declared
  (`slopbox.patch.yml`), not duplicated in a guard-only file that must be kept in
  sync.
- **Less runner-mediated state.** Every `SLOPBOX_*` env var is a small failure
  mode (ordering, quoting, drift). Fewer of them means fewer places for the
  runner and guard to disagree.

### What gives me pause

- **The guard becomes less hermetic.** Right now the guard's attack surface is
  exactly its env (+ upstream). Mounting the repo means the guard can now read
  arbitrary repo contents. That's *probably* fine (it's the trusted side), but
  it erases a clean "guard knows nothing except secrets + config" boundary in
  favor of "guard sees the whole project."
- **Two different mount patterns.** The agent currently gets the box via dir
  mode (direct) or repo mode (a *clone* at `.slopbox/agent-repo`), precisely so
  the agent doesn't touch your working copy. The guard proposal here mounts the
  *real* top-level repo (not a clone). That's a different security posture — the
  guard is trusted, so it's allowed to see the real thing — but it's worth
  making that distinction explicit, not accidental.
- **Write risk.** The guard is read-only-by-design today. Mounting the repo
  read-only must be enforced (`:ro`), or a guard bug could write into the
  project. Symmetry: the agent's mount is already rw by default, which is fine
  for the agent but *not* what we want for the guard.

### Verdict / direction

Promising, with guardrails. Likely shape: mount the repo **read-only** into the
guard, have the guard read `.slopbox/config.yml` (and possibly
`slopbox.patch.yml`) directly, and keep the runner's role to only the parts that
genuinely can't be derived from config (secret forwarding, proxy-token
generation). Enforce `:ro` and treat "guard must never write to the project" as
a hard invariant to test.

---

## Idea 2 — tools as a prefix registry over real shell commands

Instead of (or alongside) arbitrary MCP tool schemas, express the agent's
"extra capabilities" as a **named prefix map** over actual bash commands, e.g.
the config declares `npm run send-alert-email` as a callable tool, and the guard
runs exactly that (and only that) on the agent's behalf.

### The shape

```yaml
# .slopbox/config.yml
tools:
  send_alert_email: npm run send-alert-email
  list_orders:      npm run orders -- --list
  rotate_tokens:    ./scripts/rotate-tokens.sh
```

The agent never sees the shell string as a thing it composes arbitrarily; it
calls `tools/call { name: "send_alert_email", args: {...} }`, and the guard maps
the name to a fixed, pre-approved command line, substitutes a whitelisted subset
of args, runs it in a controlled environment, and returns stdout/stderr/exit
code. The MCP surface from `NEXT-STEPS.md` becomes the *front door*, and these
prefixed commands are the concrete *backends* behind it.

### Why this is genuinely good

- **The allow-list is the audit boundary.** Security collapses to "the agent may
  only invoke names that map to these exact command lines." Reviewing a config
  diff that adds/removes a named command is legible to a human in a way that
  "whitelist regex over arbitrary tool input" is not.
- **Reuses the user's own code.** The business logic already lives in
  `package.json` scripts / shell scripts. The guard doesn't need to reimplement
  anything — it just *gates* what's already there.
- **Git-native policy.** Because the map lives in `.slopbox/config.yml`, the
  tool surface is versioned and reviewable exactly like the rest of the repo.
- **Natural blast-radius control.** Each entry is one command; the guard can run
  it in a fresh exec, with a timeout, cwd pinned to the workdir, env scrubbed to
  a minimal allow-list, and stdout streamed back — all per-tool knobs.

### What gives me pause (the hard parts)

- **"args" is where the danger creeps back in.** If the guard naively splices
  user-controlled args into `npm run ...`, you've rebuilt shell injection with
  extra steps. Args must be: not shell-interpolated (use `execFile`/argument
  arrays, never `bash -c "<string>"`), and validated against a per-tool
  whitelist (type, length, charset, allowed values) declared in the config.
- **Secrets still need a story.** If `npm run send-alert-email` needs the SMTP
  password, that secret must be injected by the guard at call time (same
  credential-map machinery as `NEXT-STEPS.md`), never embedded in the command
  string or visible to the agent.
- **Stateful/blocking commands are a footgun.** A long-running or interactive
  command (`npm run serve`, anything reading stdin) needs explicit non-goals:
  timeouts, no-tty, and a clear "these tools are one-shot, bounded exec" rule.
- **Where do commands actually run?** The guard container may not contain the
  repo/node toolchain the scripts assume. So either the guard runs commands in
  an *agent-adjacent but guarded* context (Docker exec into a sidecar that has
  the toolchain), or this overlaps Idea 1 (the guard has the repo mounted and
  the right toolchain baked in). This is the biggest open question.

### Verdict / direction

Strong idea, and it composes cleanly with the MCP broker from `NEXT-STEPS.md`:
MCP gives the generic `tools/call` surface; the prefix registry is the
reviewable, git-native *content* of that surface. Biggest unresolved question is
**execution context** — where the whitelisted command actually runs and how its
toolchain and secrets are provisioned. That's the next thing to spike.

---

## Cross-cutting note

Both ideas point the same direction: the guard stops being a dumb proxy and
becomes a **policy executor that has read access to the repo's config and a
bounded exec capability for named commands**. Idea 1 is about *truth* (the
guard reads config directly), Idea 2 is about *action* (the guard executes only
named, allow-listed commands). They're complementary, and both inherit the same
two invariants from `NEXT-STEPS.md`: the agent holds exactly one secret, and
real secrets never cross into the agent.

## Open questions to resolve before promoting these into the plan

- [ ] Idea 1: confirm the guard mounts the repo **read-only**, and define what
      "guard must never write to the project" looks like as a test.
- [ ] Idea 1: decide whether the guard reads `slopbox.patch.yml` for the routing
      map directly, or whether the runner still hands it over as env.
- [ ] Idea 2: settle **execution context** — where whitelisted commands run and
      how their toolchain + secrets are provisioned (the biggest unknown).
- [ ] Idea 2: pin the argument-passing discipline (argument arrays only, no
      shell interpolation, per-tool arg validation).
- [ ] Idea 2: define the non-goals (no interactive/tty, timeouts, one-shot
      bounded exec).
