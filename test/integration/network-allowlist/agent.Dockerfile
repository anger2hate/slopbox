FROM docker:27-dind AS docker
FROM node:22.23.4-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates iproute2 iptables \
 && rm -rf /var/lib/apt/lists/*
COPY --from=docker /usr/local/bin/ /usr/local/bin/
