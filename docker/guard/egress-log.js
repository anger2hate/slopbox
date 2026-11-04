/*
 * Reader for `conntrack -E -e NEW -o xml` (via egress-log.sh).
 *
 * The conntrack-tools release on Debian bookworm (1.4.7) has no `json` output
 * mode — only `xml`, whose event stream looks like:
 *
 *   <flow type="new">
 *     <meta direction="original">
 *       <layer3 protonum="2" protoname="ipv4"><src>A.B.C.D</src><dst>W.X.Y.Z</dst></layer3>
 *       <layer4 protonum="6" protoname="tcp"><sport>58070</sport><dport>8080</dport></layer4>
 *     </meta>
 *     <meta direction="reply">...</meta>
 *     <meta direction="independent">...</meta>
 *   </flow>
 *
 * This parser is intentionally defensive: it rejects nothing, emits `null` for
 * missing fields, and a malformed/maligned line can never take the logger down.
 * Each NEW flow is normalised into the same `conn` stream the rest of the guard
 * uses, so records interleave with the dns/server entries in the host-persisted
 * GUARD_LOG_DIR/conn.log.
 *
 * Domain names are not available here (NAT sees only IP:port). Name attribution
 * comes from the dns-server.js forwarder's dns.log, correlated against the
 * resolved IP — the same "best-effort" domain<->IP mapping documented in
 * docs/egress-gateway.md.
 */

import readline from 'node:readline'

import {emit} from './logger.js'

const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity})

// Accumulate here because a <flow> may span input lines; flush each complete </flow>-terminated element as it arrives.
let buf = ''

for await (const line of rl) {
  const text = String(line).trim()
  if (!text) continue
  // Skip the XML prolog and the stream's root <conntrack> wrapper.
  if (text.startsWith('<?xml') || text === '<conntrack>' || text === '</conntrack>') continue

  buf += text
  let end
  while ((end = buf.indexOf('</flow>')) !== -1) {
    const flow = buf.slice(0, end + '</flow>'.length)
    buf = buf.slice(end + '</flow>'.length)
    handleFlow(flow)
  }
}

function handleFlow(flow) {
  const kind = attr(flow, 'flow', 'type')

  // Scope to the original-direction tuple so src/dst are the agent's address and the real (pre-NAT) destination, not the post-MASQUERADE reply shape.
  const origMeta = flow.match(/<meta direction="original">[\s\S]*?<\/meta>/)
  const meta = origMeta ? origMeta[0] : flow

  const src = tag(meta, 'src')
  const dst = tag(meta, 'dst')
  const sport = tag(meta, 'sport')
  const dport = tag(meta, 'dport')
  // proto name lives on the <layer4> element, e.g. <layer4 protoname="tcp">.
  const proto = attr(meta, 'layer4', 'protoname')

  emit('conn', {
    event: 'flow',
    kind,
    proto: proto ?? null,
    src: src ?? null,
    dst: dst ?? null,
    sport: sport ?? null,
    dport: dport ?? null
  })
}

// Extract an attribute value from the first <tag ...> element in `s`, or null.
function attr(s, tagName, attrName) {
  const m = s.match(new RegExp(`<${tagName}\\b[^>]*\\b${attrName}="([^"]*)"`))
  return m ? m[1] : null
}

// Extract the text content of the first <name>...</name> in `s`, or null.
function tag(s, name) {
  const m = s.match(new RegExp(`<${name}>([^<]*)</${name}>`))
  return m ? m[1] : null
}
