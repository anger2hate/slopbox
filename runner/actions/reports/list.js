import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {output} from '#runner/util/renderer.js'

export function names(boxes) {
  for (const box of boxes) {
    output.line(box.Name)
  }
}

const HEADERS = ['NAME', 'STATUS', 'DISK', 'MEMORY (GB)']

export function table(rows) {
  const data = rows.map((row) => [
    row.name,
    row.status,
    formatBytes(row.diskBytes),
    formatMemoryGB(row.memoryBytes)
  ])
  output.table(HEADERS, data)
}
