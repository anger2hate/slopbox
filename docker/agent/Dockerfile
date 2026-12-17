
FROM node:22.23.4-slim

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

# Enable corepack and prepare pnpm
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

ARG DSH_VERSION=0.2.2-rc.5

# Install dsh.
RUN pnpm install -g @deepseek-ai/dsh@${DSH_VERSION} \
 && pnpm cache clean

# Docker-in-Docker opt-in (agent.dind, consumed by the entrypoint's dockerd gate).
# Off by default: the docker daemon is only installed when DIND=true is passed as a
# build-arg (from docker/compose.yaml build.args, fed by SLOPBOX_AGENT_DIND).
ARG DIND=false

# Optional PEM of an ambient TLS-intercepting CA (the box slopbox is running *inside*,
# surfaced as SLOPBOX_CA_CERT by the outer agent). When nested behind slopbox (or any
# upstream MITM), the base image has no ca-certificates bundle yet, so apt's first
# `update` over the re-signed HTTPS fails with "certificate is NOT trusted". Trusting
# that CA — and forcing apt onto https:// (the interceptor serves correct repo content
# only over 443) — lets the very first `apt-get update` succeed. Empty by default.
ARG SLOPBOX_BUILD_CA=""

# Always materialize the (possibly empty) ambient CA at a fixed path, and force apt onto
# https:// when it is present. `NODE_EXTRA_CA_CERTS` below then makes every later npm fetch
# also trust the re-signed HTTPS (Node does not read /etc/ssl/certs/ca-certificates.crt).
RUN mkdir -p /usr/local/share/ca-certificates /etc/ssl/certs \
 && printf '%s' "${SLOPBOX_BUILD_CA}" > /usr/local/share/ca-certificates/slopbox-build-ca.crt \
 && if [ -n "${SLOPBOX_BUILD_CA}" ]; then \
      cp /usr/local/share/ca-certificates/slopbox-build-ca.crt /etc/ssl/certs/ca-certificates.crt \
      && sed -i 's|http://|https://|g' /etc/apt/sources.list.d/debian.sources; \
    fi

# Trust the ambient CA for apt (gnutls) and npm/node (NODE_EXTRA_CA_CERTS).
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/slopbox-build-ca.crt

# Install prereqs for dsh, plus iproute2 (for `ip route replace` in entrypoint.sh
# to pin the default route to the guard).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git iproute2 \
 && rm -rf /var/lib/apt/lists/*

# Conditionally install Docker (Docker-in-Docker) only when opted in. Kept as a single
# `if` so the default image stays lean and the apt cache is always cleaned.
RUN if [ "${DIND}" = "true" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends curl \
      && curl -fsSL https://get.docker.com -o get-docker.sh \
      && sh get-docker.sh \
      && rm get-docker.sh \
      && rm -rf /var/lib/apt/lists/*; \
    fi

# Install the entrypoint's own dependencies (the `yaml`/`dotenv` parsers the credential-placement
# service uses; versions match the runner's).
WORKDIR /usr/local/agent
COPY package*.json ./
RUN npm install --omit=dev
COPY services/ ./services/
COPY util/ ./util/

# Run as root to allow docker in docker. DSH_HOME lives under /root/.slopbox/dsh/default
# (not dsh's /root/.dsh) so an agent container's dsh home matches the host master-home
# path slopbox resolves outside containers (~/.slopbox/dsh/default); this lets a nested
# `slopbox setup` operate on the same home the agent itself uses.
ENV DSH_HOME=/root/.slopbox/dsh/default

# Disable session telemetry (any non-empty value opts out).
ENV DSH_TELEMETRY_DISABLED=1

RUN mkdir -p ${DSH_HOME}/profiles/web \
 && chmod 700 ${DSH_HOME}

# Slopbox branding: ship the DSH client bundle into the image and place the
# wordmark asset where the bundle's `./assets/*` export resolves it. The
# entrypoints install the bundle into the *effective* profile at runtime
# (`/dsh-home` for setup, `/root/.slopbox/dsh/default` for the agent), because both are
# bind-mounted over the image's own profile home.
COPY dsh/slopbox-branding/ /usr/local/etc/slopbox/dsh-branding/
COPY resources/slopbox-logo.png /usr/local/etc/slopbox/dsh-branding/lib/assets/slopbox-logo.png
COPY resources/slopbox-logo-mark.png /usr/local/etc/slopbox/dsh-branding/lib/assets/slopbox-logo-mark.png
COPY resources/slopbox-logo-name.png /usr/local/etc/slopbox/dsh-branding/lib/assets/slopbox-logo-name.png

# Overwrite the shipped web favicon + browser title with Slopbox's. These are
# baked into the frontend dist and compiled layout bundle (not reachable by a
# plugin slot), so patch them at build time after the favicon assets land.
COPY bin/apply-branding.sh /usr/local/bin/apply-branding.sh
RUN chmod +x /usr/local/bin/apply-branding.sh \
 && /usr/local/bin/apply-branding.sh

# Slopbox setup kiosk: ship the DSH client bundle that strips the sidebar and
# auto-opens Settings > Models during `slopbox setup`. Disabled by default so
# seeded boxes keep the standard UI; setup-entrypoint.sh enables it.
COPY dsh/slopbox-setup/ /usr/local/etc/slopbox/dsh-setup/

ARG WORKDIR=/slopbox
WORKDIR ${WORKDIR}

COPY dsh/slopbox.patch.yaml /usr/local/etc/slopbox.patch.yaml
COPY dsh/slopbox-setup.patch.yaml /usr/local/etc/slopbox-setup.patch.yaml

# Interactive `slopbox shell` prompt (service@project cwd) — sourced by bash's ~/.bashrc.
COPY bashrc /root/.bashrc

EXPOSE 3080

COPY bin/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY bin/setup-entrypoint.sh /usr/local/bin/setup-entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/setup-entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]