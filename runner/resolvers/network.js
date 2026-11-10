import {createHash} from 'node:crypto'

export function proxySubnet(box) {
  const digest = createHash('sha256').update(box).digest('hex')
  const int = BigInt(`0x${digest}`)
  const byte2 = parseInt((int % 255n) + 1n) // Add 1 to exclude the 10.0.0.0/16 block
  const byte3 = parseInt((int / 255n) % 256n) // Next digit is fully weighted
  const byte4 = parseInt(8n * ((int / 255n / 256n) % 32n)) // Each subnet has 8 addresses.
  return `10.${byte2}.${byte3}.${byte4}/29`
}

const regex = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})/

export function guardIp(box) {
  const subnet = proxySubnet(box)
  const match = subnet.match(regex)
  const [, prefix, lastByte] = match
  return `${prefix}.${parseInt(lastByte) + 2}`
}

export function agentIp(box) {
  const subnet = proxySubnet(box)
  const match = subnet.match(regex)
  const [, prefix, lastByte] = match
  return `${prefix}.${parseInt(lastByte) + 3}`
}
