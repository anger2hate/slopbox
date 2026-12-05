import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {output, styleOut} from '#runner/util/renderer.js'

export function names(boxes) {
  for (const box of boxes) {
    output.line(box.Name)
  }
}

const HEADERS = ['NAME', 'STATUS', 'DISK', 'MEMORY (GB)']

export function table(rows) {
  const head = HEADERS.map((h) => styleOut.key(h))
  const data = rows.map((row) => [
    row.name,
    statusCell(row.status),
    formatBytes(row.diskBytes),
    formatMemoryGB(row.memoryBytes)
  ])
  output.table(head, data)
}

// Color the STATUS cell by lifecycle: green while running, red when exited/stopped, else dim.
function statusCell(raw) {
  const status = String(raw ?? '-')
  if (/^running/.test(status)) return styleOut.running(status)
  if (/^(exited|stopped|dead|failed|created|paused)/.test(status)) return styleOut.stopped(status)
  return styleOut.dim(status)
}
