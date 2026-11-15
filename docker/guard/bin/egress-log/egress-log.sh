#!/bin/sh
#
# Streams conntrack flow events into the guard's conn.log (JSON lines).
#
# Replaces the `-j LOG`/dmesg approach for egress audit: `conntrack -E` reads the
# guard's own netns event stream (no CAP_SYSLOG needed, unlike reading the host
# ring buffer), and parser.js normalises each NEW flow into the same `conn`
# stream the rest of the guard uses, so records land in the host-persisted
# GUARD_LOG_DIR/conn.log alongside dns/server/connect entries.
#
# `-o xml` (NOT `-o json`): the conntrack-tools release Debian bookworm ships
# (1.4.7) does not know the `json` output mode — it only accepts `xml`. The XML
# event stream is still machine-readable (one <flow/> element per event), which
# parser.js (alongside this wrapper) parses.
#
# Kept as a tiny wrapper so the stream pipe is visible in the container's process
# list and dies cleanly with PID 1.

set -eu

GUARD_LOG_DIR=${GUARD_LOG_DIR:-/usr/local/guard/logs}
mkdir -p "${GUARD_LOG_DIR}"

exec conntrack -E -e NEW -o xml | node /usr/local/guard/bin/egress-log/parser.js
