
FROM node:22.23.4-slim

WORKDIR /usr/local/guard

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

ENTRYPOINT ["bin/entrypoint.sh"]
CMD ["npm", "start"]
