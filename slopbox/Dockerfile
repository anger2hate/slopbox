
FROM node:22-slim

ARG DSH_VERSION=0.2.0-rc.2

# Install curl, download the Docker install script, and run it.
# This installs dockerd + containerd. The daemon is started by the entrypoint
# with --storage-driver=vfs (no mount() required, works under nested overlay).
RUN apt-get update && apt-get install -y curl \
    && curl -fsSL https://get.docker.com -o get-docker.sh \
    && sh get-docker.sh \
    && rm get-docker.sh \
    && rm -rf /var/lib/apt/lists/*

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git socat \
 && rm -rf /var/lib/apt/lists/*

RUN npm install -g @deepseek-ai/dsh@${DSH_VERSION} \
 && npm cache clean --force

# Everything runs as root (Docker-in-Docker requires it), so there is no
# separate unprivileged user. DSH state lives under /root/.dsh.
ENV DSH_HOME=/root/.dsh

RUN mkdir -p ${DSH_HOME}/profiles/web \
 && chmod 700 ${DSH_HOME}

WORKDIR /slop

EXPOSE 3080 3090

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
