
FROM node:22-slim

ARG DSH_VERSION=0.2.0-rc.2

# Install dependencies for Docker in Docker.
RUN apt-get update && apt-get install -y curl \
    && curl -fsSL https://get.docker.com -o get-docker.sh \
    && sh get-docker.sh \
    && rm get-docker.sh \
    && rm -rf /var/lib/apt/lists/*

# Install prereqs for dsh.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git socat \
 && rm -rf /var/lib/apt/lists/*

# Install dsh.
RUN npm install -g @deepseek-ai/dsh@${DSH_VERSION} \
 && npm cache clean --force

# Run as root to allow docker in docker.
ENV DSH_HOME=/root/.dsh

# Setup the credentials directory for dsh.
RUN mkdir -p ${DSH_HOME}/profiles/web \
 && chmod 700 ${DSH_HOME}

# Where the box is mounted (see docker/compose.yml); dsh treats the
# working directory as its workspace. The box's own directory name is
# injected per box so the agent works at /<dirname>.
ARG WORKDIR=/slopbox
WORKDIR ${WORKDIR}

# Expose the socat port (3090) as the dsh port (3080)
EXPOSE 3080 3090

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]