
FROM node:22.23.4-slim

ARG DSH_VERSION=0.2.0-rc.2

# Install dependencies for Docker in Docker.
RUN apt-get update && apt-get install -y curl \
    && curl -fsSL https://get.docker.com -o get-docker.sh \
    && sh get-docker.sh \
    && rm get-docker.sh \
    && rm -rf /var/lib/apt/lists/*

# Install prereqs for dsh, plus iproute2 (for `ip route replace` in entrypoint.sh
# to pin the default route to the guard).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git iproute2 \
 && rm -rf /var/lib/apt/lists/*

# Install dsh.
RUN npm install -g @deepseek-ai/dsh@${DSH_VERSION} \
 && npm cache clean --force

# Install the entrypoint's own dependencies (the `yaml`/`dotenv` parsers the credential-placement
# service uses; versions match the runner's).
WORKDIR /usr/local/agent
COPY package*.json ./
RUN npm install --omit=dev
COPY services/ ./services/
COPY util/ ./util/

WORKDIR ${WORKDIR}

# Run as root to allow docker in docker.
ENV DSH_HOME=/root/.dsh

# Disable session telemetry (any non-empty value opts out).
ENV DSH_TELEMETRY_DISABLED=1

RUN mkdir -p ${DSH_HOME}/profiles/web \
 && chmod 700 ${DSH_HOME}

ARG WORKDIR=/slopbox
WORKDIR ${WORKDIR}

COPY dsh/slopbox.patch.yaml /usr/local/etc/slopbox.patch.yaml

EXPOSE 3080

COPY bin/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]