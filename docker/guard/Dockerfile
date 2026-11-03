
FROM node:22.23.4-slim

WORKDIR /usr/local/guard

# iptables (REDIRECT rules) + redsocks (transparent TCP proxy) for Option B egress,
# and iproute2 so egress.sh can discover its guard-egress address for loop-avoidance.
RUN apt-get update \
 && apt-get install -y --no-install-recommends iptables redsocks iproute2 \
 && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# The guard needs NET_ADMIN to manage iptables (granted via compose cap_add).
COPY egress.sh /usr/local/bin/egress.sh
RUN chmod +x /usr/local/bin/egress.sh

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/egress.sh"]
CMD ["npm", "start"]
