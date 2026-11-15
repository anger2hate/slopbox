/*
 * Reads `conntrack -E -e NEW -o xml` (via egress-log.sh) and normalizes each flow into
 * the shared `conn` stream. The conntrack release here (1.4.7) has no `json` mode, only
 * `xml`; parsing is defensive (rejects nothing, nulls for missing fields).
 *
 * Domain names aren't available at this layer (NAT sees only IP:port); attribution comes
 * from dns-server.js's dns.log. See docs/guard-services/egress.md.
 */

import readline from 'node:readline'

import {emit} from '../../util/logger.js'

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
