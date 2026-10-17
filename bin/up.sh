#!/bin/sh
# up.sh — start the agent stack and print the GUI URL that works on the host.
#
# docker-compose.yml publishes the agent's relay port (3090) on a *random*
# free host port, while dsh prints its URL with the container-internal port
# (3080). This script starts the stack, then stitches the real host port and
# dsh's token together into one clickable URL.
#
# Usage:
#   bin/up.sh            build + start, print the URL, exit
#   bin/up.sh --logs     build + start, print the URL, then follow logs
#
# Equivalent: npm start

set -eu

# Run from the repo root so compose finds docker-compose.yml.
cd "$(dirname "$0")/.."

service=agent
relay_port=3090

docker compose up -d --build

# Where the GUI actually lives on the host, e.g. 127.0.0.1:52186.
host="$(docker compose port "$service" "$relay_port" || true)"
if [ -z "$host" ]; then
  echo "up: the container is up but port $relay_port is not published." >&2
  echo "    check: docker compose ps && docker compose logs $service" >&2
  exit 1
fi

# dsh prints its URL line (with token) some time after boot — on a cold
# start this can take well over 30s, so wait up to 90s. Keep the greps
# plain and escape-free: POSIX leaves backslash escapes in -E patterns
# undefined, so they work (or break) depending on the grep build.
echo "waiting for dsh to print its URL (up to 90s on a cold boot) ..."
token=""
i=0
while [ "$i" -lt 180 ]; do
  line="$(docker compose logs --no-color "$service" 2>/dev/null \
    | grep 'dsh web:' | grep -oE 'token=[A-Za-z0-9_-]+' | tail -n 1 || true)"
  if [ -n "$line" ]; then
    token="${line#token=}"
    break
  fi
  i=$((i + 1))
  sleep 0.5
done

echo ""
if [ -n "$token" ]; then
  echo "  agent UI : http://${host}/?token=${token}"
else
  echo "  agent UI : http://${host}/?token=<not printed yet>"
  echo "              no 'dsh web:' line found — dsh may still be booting."
  echo "              check: docker compose logs $service"
  echo "              or simply re-run this script once it's up (it's quick)."
fi
echo ""
echo "  logs     : docker compose logs -f $service   (Ctrl-C keeps it running)"
echo "  stop     : docker compose down"
echo ""

# The URL is the deliverable — exit right after printing it so it stays the
# last thing on screen. --logs opts into tailing the agent afterwards.
if [ "${1:-}" = "--logs" ]; then
  exec docker compose logs -f "$service"
fi
