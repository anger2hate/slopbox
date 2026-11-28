import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {out} from '#runner/util/logger.js'

export function names(boxes) {
  for (const box of boxes) {
    out(box.Name)
  }
}

export function table(rows) {
  const formattedRows = rows.map((row) => ({
    name: row.name,
    status: row.status,
    disk: formatBytes(row.diskBytes),
    memory: formatMemoryGB(row.memoryBytes)
  }))
  const headers = ['NAME', 'STATUS', 'DISK', 'MEMORY (GB)']
  if (formattedRows.length === 0) {
    out(headers.join('   '))
    return
  }

  const widths = headers.map((header, i) => Math.max(
    header.length,
    ...formattedRows.map((row) => [row.name, row.status, row.disk, row.memory][i].length)
  ))

  const format = (row) => {
    const cells = [row.name, row.status, row.disk, row.memory]
    return cells.map((cell, j) => cell.padEnd(widths[j])).join('   ').trimEnd()
  }

  out(headers.map((header, i) => header.padEnd(widths[i])).join('   ').trimEnd())
  for (const row of formattedRows) {
    out(format(row))
  }
}
