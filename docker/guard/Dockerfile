
FROM node:22.23.4-slim

WORKDIR /usr/local/guard

# iptables (FORWARD/NAT rules) for the egress router, conntrack for the flow
# logger, and iproute2 so egress.sh can discover its interfaces by subnet.
RUN apt-get update \
 && apt-get install -y --no-install-recommends iptables iproute2 conntrack \
 && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# The guard needs NET_ADMIN to manage iptables/sysctl (granted via compose cap_add).
COPY egress.sh /usr/local/bin/egress.sh
COPY egress-log.sh /usr/local/bin/egress-log.sh
RUN chmod +x /usr/local/bin/egress.sh /usr/local/bin/egress-log.sh

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/egress.sh"]
CMD ["npm", "start"]
