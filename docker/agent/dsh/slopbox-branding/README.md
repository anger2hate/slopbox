# Slopbox branding

A DSH client bundle that replaces the default DeepSeek Harness brand with the
Slopbox wordmark in the two Web UI brand surfaces:

- **Sidebar** — occupies `sidebar.brand.mark` and `sidebar.brand.name` (the
  expanded brand row and the collapsed rail's mark).
- **Blank-home hero** — occupies `conversation.hero.brand.mark`, rendering the
  square Slopbox emblem at the default 34px edge in place of the stock fish mark.
- **Sidebar settings** — replaces the shipped account "More" launcher with the
  classic icon + "Settings" trigger, which opens the Settings panel.

It also disables the shipped `ui-brand-official` occupant so the Slopbox mark is
the sole occupant regardless of `DSH_CLIENT_BUILD_PROFILE`.

## Browser tab and favicon

The favicon and browser `<title>` are **not** client slots — DSH serves them
straight from the built frontend dist (`@deepseek-ai/dsh-web-frontend/dist`)
and derives the runtime title from a build-time literal in
`@deepseek-ai/dsh-client-ui-layout`. So this bundle ships the favicon set in
[`favicon/`](favicon/) and the agent image overwrites those shipped files at
build time via [`bin/apply-branding.sh`](../bin/apply-branding.sh):

- Copies the Slopbox `favicon.ico`, `favicon-*.png`, `apple-touch-icon.png`,
  and Android icons over `dist/`, writes a Slopbox `manifest.webmanifest`, and
  rewrites `index.html`'s `<title>` + `<link rel="icon">` chain.
- Patches the compiled `productTitle` (the hardcoded "DeepSeek Harness") to
  "Slopbox" so the runtime `document.title` shows Slopbox after mount; a
  selected session still prefixes it as "session — Slopbox".

## Appearance overrides

`client.js` additionally restyles the shipped UI:

- Renders the square emblem in `sidebar.brand.mark`, the wide wordmark in
  `sidebar.brand.name`, and the square emblem again as the blank-home hero mark.
- Keeps the hero at the default DSH presentation — 34px mark, full opacity —
  swapping the fish artwork for the Slopbox emblem, and dims the headline
  (`opacity: 0.5`) while hiding the "Preview" badge and the fish hitbox.
- Replaces the hero headline copy, "Into the Unknown", with the Slopbox
  tagline "Keep the slop in the box" via a scoped DOM rewrite, rendered in the
  app's monospace face (`--ds-font-family-code`) at 24px, kept to a single line
  and ellipsized when it overflows.
- Replaces the sidebar-foot account "More" menu with an icon + "Settings"
  launcher registered into `settings.launcher` at `order: -1` so it wins the
  single-slot election over the shipped account menu. It calls the shell's
  `openSettings()` and matches the shipped trigger row's geometry; the
  collapsed rail shows only the gear.

The retained overrides use the readable class-name suffixes the CSS-module
build preserves (`[class*="brandIdentity"]`, `[class*="titleGroup"]`,
`[class*="previewBadge"]`, `[class*="fishHitbox"]`).

## Files

| File | Purpose |
|---|---|
| `package.json` | Bundle manifest: `dsh.bundle.patch`, `dsh.client`, and the `./assets/*` → `./lib/assets/*` export the client asset route serves |
| `client.js` | Browser half: injects the brand slots + Settings launcher and renders the logos and Settings trigger |
| `index.js` | Host half: empty `apply()` (rendering is client-only) |
| `favicon/*` | Favicon PNGs, ICO, and `site.webmanifest` copied over the shipped dist at build time |
| `cordis.patch.yml` | Inserts the `slopbox-branding` row and disables `ui-brand-official` |
| `locale/en.json` | Plugin Manager title/description |
| `icon.svg` | Plugin inventory icon |
| `lib/assets/slopbox-logo-mark.png` | Square emblem for `sidebar.brand.mark` and the blank-home hero (copied from `docker/agent/resources/`) |
| `lib/assets/slopbox-logo-name.png` | Wide wordmark for `sidebar.brand.name` (copied from `docker/agent/resources/`) |
| `lib/assets/slopbox-logo.png` | Combined logo (copied from `docker/agent/resources/`; no longer referenced by the hero) |

## How it ships and loads

The agent image `COPY`s this directory (and the PNG asset) to
`/usr/local/etc/slopbox/dsh-branding`. At container start, both entrypoints run

```sh
dsh plugin --profile web add -w /usr/local/etc/slopbox/dsh-branding
```

idempotently (skipped when the package is already in `dsh.profile.bundles`).
This installs the bundle into the *effective* profile home — the bind-mounted
master home in `slopbox setup`, and the seeded store `.dsh` in `slopbox up` —
so the brand propagates to every box through profile seeding.

`dsh plugin` forwards to pnpm in the profile directory, links the checkout, and
appends `@slopbox/dsh-branding` to `dsh.profile.bundles`, applying this bundle's
patch after `dsh-web-app`. The client half is served by the client module
system's `/plugins/<id>/client.js` route; the logo PNGs are served by the
asset route and referenced from `client.js` with
`require.asset("plugins/@slopbox/dsh-branding/assets/slopbox-logo-mark.png")`
and `require.asset("plugins/@slopbox/dsh-branding/assets/slopbox-logo-name.png")`.
