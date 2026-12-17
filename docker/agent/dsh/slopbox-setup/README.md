# Slopbox setup kiosk

A DSH client bundle that turns `slopbox setup` into a single-surface flow:

- **Sidebar** — hides the sidebar menu options, the workspace browser, and the
  footer actions, leaving the Slopbox wordmark up top and the bottom-left
  Settings trigger.
- **Conversation** — hides the blank-home hero, the chat composer, and the
  header's top-right corner (`conversation.session.header.corner`); setup is
  for adding models, not chatting.
- **Settings → Models** — opens the Settings panel with the Models section
  selected, automatically.
- **Models add card** — keeps only "Custom model API": the "Third-party model
  provider" segment is hidden and Custom is auto-selected.

It is active only during `slopbox setup`. The row ships `disabled: true`, so
normal boxes — which seed the master `web` profile — keep the standard DSH UI;
`setup-entrypoint.sh` enables it with a setup-only `--patch` overlay.

## How it works

`client.js` does three things:

1. Injects a `<style>` element that hides the sidebar's New Session row, the
   panel list + workspace browser, the collapse toggle, and the entire
   conversation surface (blank hero + composer) including the header's
   top-right corner, using the same CSS-module class-name suffix technique as
   `slopbox-branding` plus DSH's stable data attributes. The scroll region
   stays mounted as an empty flex spacer, and only the additive footer-action
   seat is hidden, so the bottom-left Settings trigger stays pinned to the
   bottom of the sidebar:

   ```css
   [data-sidebar-toggle],
   [class*="newSessionRow"],
   [class*="panelList"],
   [class*="regionArea"],
   [class*="scrollFade"],
   [class*="footArea"] > [class*="footerActions"],
   [data-conversation-content],
   [data-conversation-header-corner] { display: none !important; }
   ```

2. Registers one final `settings.onboarding` step that opens Settings → Models
   through the coordinator's `openSection('models')` and then completes
   itself. The Settings panel portals to `document.body`, so it stays visible
   even though the surrounding sidebar chrome and conversation are hidden.

3. Hides "Third-party model provider" and auto-selects "Custom model API" in
   the Models add card. The card's mode switch is a `SegmentedControl` that
   renders one `button[role="tab"]` per mode with ids ending in the option
   values (`-catalog`, `-custom`), so the selectors are locale-independent.
   The stylesheet hides the catalog tab and stretches the sliding indicator
   across the single remaining segment, and a `MutationObserver` clicks the
   custom tab whenever it mounts so React's selected mode follows — CSS alone
   can hide the tab, but not the still-active catalog panel:

   ```css
   [role="tab"][id$="-catalog"] { display: none !important; }
   [role="tablist"]:has([id$="-custom"]) {
     --dsh-segment-count: 1 !important;
     --dsh-segment-index: 0 !important;
   }
   ```

The setup overlay suppresses DSH's built-in first-run onboarding — the
versioned welcome notice and the conditional DeepSeek credential step — so
they complete without painting, and points first-use default-workspace
creation at a writable directory so the headless setup container does not show
the "Unable to create default workspace" toast. Opening the panel from the
`settings.launcher` seat on mount races that coordinator (the shell closes the
panel the moment a step appears), which is why the auto-open rides an
onboarding step instead: it runs after the suppressed steps complete, so
nothing closes the panel.

## Files

| File | Purpose |
|---|---|
| `package.json` | Bundle manifest: `dsh.bundle.patch` and `dsh.client` (web, immediate) |
| `client.js` | Browser half: hides sidebar options (keeps the Settings trigger), auto-opens Settings → Models, and forces Custom model API |
| `index.js` | Host half: empty `apply()` (rendering is client-only) |
| `cordis.patch.yml` | Inserts the `slopbox-setup` row, `disabled: true` |
| `locale/en.json` | Plugin Manager title/description |
| `icon.svg` | Plugin inventory icon |

## How it ships and loads

The agent image `COPY`s this directory to `/usr/local/etc/slopbox/dsh-setup`.
Both entrypoints install it idempotently into the effective web profile
(`dsh plugin --profile web add -w /usr/local/etc/slopbox/dsh-setup`), so the
disabled row stays resolvable in seeded boxes. Only `setup-entrypoint.sh`
passes the extra `slopbox-setup.patch.yaml` overlay that enables the row and
suppresses first-run onboarding.

The client half is served by the client module system's
`/plugins/@slopbox/dsh-setup/client.js` route.
