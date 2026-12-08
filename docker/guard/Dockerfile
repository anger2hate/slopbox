
FROM node:22.23.4-slim

WORKDIR /usr/local/guard

# Optional PEM of an ambient TLS-intercepting CA (see docker/agent/Dockerfile). When
# nested behind slopbox the base image has no ca-certificates, so trust the CA and
# force apt onto https:// before the first `update` (empty by default).
ARG SLOPBOX_BUILD_CA=""

RUN mkdir -p /usr/local/share/ca-certificates /etc/ssl/certs \
 && printf '%s' "${SLOPBOX_BUILD_CA}" > /usr/local/share/ca-certificates/slopbox-build-ca.crt \
 && if [ -n "${SLOPBOX_BUILD_CA}" ]; then \
      cp /usr/local/share/ca-certificates/slopbox-build-ca.crt /etc/ssl/certs/ca-certificates.crt \
      && sed -i 's|http://|https://|g' /etc/apt/sources.list.d/debian.sources; \
    fi

# Trust the ambient CA for apt (gnutls) and npm/node (NODE_EXTRA_CA_CERTS).
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/slopbox-build-ca.crt

# iptables (FORWARD/NAT rules) for the egress router, conntrack for the flow
# logger, and iproute2 so entrypoint.sh can discover its interfaces by subnet.
RUN apt-get update \
 && apt-get install -y --no-install-recommends iptables iproute2 conntrack \
 && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# The guard needs NET_ADMIN to manage iptables/sysctl (granted via compose cap_add).
# The scripts run in place under WORKDIR /usr/local/guard (bin/entrypoint.sh invokes
# bin/egress-log/egress-log.sh by absolute path), so just mark them executable.
RUN chmod +x bin/entrypoint.sh bin/egress-log/egress-log.sh

# Interactive `slopbox shell` prompt (service@project cwd) — sourced by bash's ~/.bashrc.
COPY bashrc /root/.bashrc

ENTRYPOINT ["bin/entrypoint.sh"]
CMD ["npm", "start"]
