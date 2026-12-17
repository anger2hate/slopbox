#!/bin/sh
# Overwrite the shipped DSH web favicon and browser title with Slopbox's.
#
# DSH serves the browser-tab favicon and <title> straight from the built
# frontend dist (`@deepseek-ai/dsh-web-frontend/dist`) and derives the runtime
# title from a build-time literal in `@deepseek-ai/dsh-client-ui-layout`. Both
# live under the global pnpm store, whose real path carries a per-version hash,
# so we resolve them by glob rather than hardcoding the store hash.
#
# This runs at image build (no runtime hook needed) and is intentionally simple:
# copy Slopbox's favicon set over the shipped files and patch the title text.
set -eu

STORE="${PNPM_HOME:-/pnpm}/global/5/.pnpm"
FAVICON_SRC="/usr/local/etc/slopbox/dsh-branding/favicon"

# Locate the two packages by their scoped name; version suffix is intentionally
# wildcarded so a DSH_VERSIon bump does not silently skip the overwrite.
FRONTEND_DIST=$(ls -d "$STORE/@deepseek-ai+dsh-web-frontend@"*/node_modules/@deepseek-ai/dsh-web-frontend/dist 2>/dev/null | head -n 1)
LAYOUT_PKG=$(ls -d "$STORE/@deepseek-ai+dsh-client-ui-layout@"*/node_modules/@deepseek-ai/dsh-client-ui-layout 2>/dev/null | head -n 1)

if [ -z "${FRONTEND_DIST:-}" ] || [ -z "${LAYOUT_PKG:-}" ]; then
  echo "slopbox-brand: could not locate dsh-web-frontend dist or dsh-client-ui-layout; skipping favicon/title overwrite" >&2
  exit 0
fi

echo "slopbox-brand: overwriting favicon + title in ${FRONTEND_DIST}"

# Favicon set (dist filename -> Slopbox source).
cp "${FAVICON_SRC}/apple-touch-icon.png"    "${FRONTEND_DIST}/apple-touch-icon.png"
cp "${FAVICON_SRC}/favicon-32x32.png"       "${FRONTEND_DIST}/favicon-32x32.png"
cp "${FAVICON_SRC}/favicon-16x16.png"       "${FRONTEND_DIST}/favicon-16x16.png"
cp "${FAVICON_SRC}/favicon.ico"             "${FRONTEND_DIST}/favicon.ico"
cp "${FAVICON_SRC}/android-chrome-192x192.png" "${FRONTEND_DIST}/icon-192.png"
cp "${FAVICON_SRC}/android-chrome-512x512.png" "${FRONTEND_DIST}/icon-512.png"
cp "${FAVICON_SRC}/android-chrome-512x512.png" "${FRONTEND_DIST}/icon-maskable-512.png"

# Manifest (name the app Slopbox, reference the in-dist icons).
cat > "${FRONTEND_DIST}/manifest.webmanifest" <<'EOF'
{"name":"Slopbox","short_name":"Slopbox","icons":[{"src":"./icon-192.png","sizes":"192x192","type":"image/png"},{"src":"./icon-512.png","sizes":"512x512","type":"image/png"},{"src":"./icon-maskable-512.png","sizes":"512x512","type":"image/png","purpose":"maskable"}],"theme_color":"#ffffff","background_color":"#ffffff","display":"standalone","start_url":"."}
EOF

# index.html: Slopbox title + PNG favicon chain (replaces the shipped SVG links).
cat > "${FRONTEND_DIST}/index.html" <<'EOF'
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="manifest" href="./manifest.webmanifest" />
    <link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="Slopbox" />
    <link rel="icon" href="./favicon.ico" sizes="any" />
    <link rel="icon" type="image/png" sizes="32x32" href="./favicon-32x32.png" />
    <link rel="icon" type="image/png" sizes="16x16" href="./favicon-16x16.png" />
    <title>Slopbox</title>
    <script type="module" crossorigin src="./assets/index-Ciz7DZxv.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/vendor-BUMdD3V7.js">
    <link rel="stylesheet" crossorigin href="./assets/vendor-DV2921Zo.css">
    <link rel="stylesheet" crossorigin href="./assets/index-CSAdOBx6.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
EOF

# Runtime product title: the compiled layout bundle hardcodes `DeepSeek Harness`
# when DSH_CLIENT_TITLE was unset at build time. Patch it so document.title
# shows Slopbox once the app mounts.
if grep -q 'productTitle=`DeepSeek Harness`' "${LAYOUT_PKG}/lib/client.js"; then
  sed -i 's/productTitle=`DeepSeek Harness`/productTitle=`Slopbox`/' "${LAYOUT_PKG}/lib/client.js"
  echo "slopbox-brand: patched runtime product title to Slopbox"
else
  echo "slopbox-brand: product title literal not found (already patched or changed upstream); left as-is" >&2
fi

echo "slopbox-brand: favicon/title overwrite complete"
