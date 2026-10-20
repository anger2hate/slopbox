// Human-readable formatting helpers for `slopbox list` output. Kept pure and
// dependency-free so they are straightforward to unit test.

// Binary byte units mirror the way docker reports sizes (KiB/MiB/GiB).
const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
const MEM_UNITS = {B: 0, kB: 1, MB: 2, GB: 3, TB: 4, KiB: 1, MiB: 2, GiB: 3, TiB: 4}

// Formats a byte count into a compact, human-readable string, e.g.
// `formatBytes(0)` → "0B", `formatBytes(1536)` → "1.5KiB".
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0B'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = value >= 100
    ? String(Math.round(value))
    : value >= 10
      ? String(Math.round(value * 10) / 10)
      : String(Math.round(value * 100) / 100)
  return `${rounded}${BYTE_UNITS[unit]}`
}

// Formats a byte count in decimal gigabytes (GB), used by the MEMORY column.
// `formatMemoryGB(128_000_000)` → "0.13".
export function formatMemoryGB(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00'
  return (bytes / 1e9).toFixed(2)
}

// Parses the "used" side of a `docker stats` MemUsage value into bytes.
// Input looks like "58.32MiB / 7.602GiB" or "123MB / 1.234GB". Returns 0 when
// the value can't be parsed (unknown unit, empty input, non-string).
export function parseMemUsageBytes(memUsage) {
  if (typeof memUsage !== 'string') return 0
  const used = memUsage.split('/')[0].trim()
  if (!used) return 0

  const match = used.match(/^([\d.]+)\s*(B|kB|MB|GB|TB|KiB|MiB|GiB|TiB)$/)
  if (!match) return 0

  const value = Number(match[1])
  if (!Number.isFinite(value)) return 0

  const unit = match[2]
  // IEC units (KiB/MiB/GiB/TiB) and raw bytes are base-1024; SI
  // units (kB/MB/GB/TB) are base-1000.
  const base = unit === 'B' || unit.endsWith('iB') ? 1024 : 1000
  return value * Math.pow(base, MEM_UNITS[unit])
}
