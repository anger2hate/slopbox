
FROM node:22-slim

ARG DSH_VERSION=0.2.0-rc.2

WORKDIR /slop

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
