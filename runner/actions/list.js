import {projectDiskAndMemory} from '#runner/lib/usage.js'
import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {out} from '#runner/util/logger.js'

// Bare domain action: render a list of box stacks (already enumerated + filtered by the resolver). `boxes` are compose stack objects with `Name`/`Status`; this file never queries docker.
export async function list(boxes, {quiet = false} = {}) {
  if (quiet) {
    for (const box of boxes) {
      out(box.Name)
    }
    return
  }

  // Resolve usage before rendering so columns line up regardless of probe time.
  const rows = []
  for (const box of boxes) {
    const {diskBytes, memoryBytes} = await projectDiskAndMemory(box.Name)
    rows.push({
      name: box.Name,
      status: box.Status || '-',
      disk: formatBytes(diskBytes),
      memory: formatMemoryGB(memoryBytes)
    })
  }

  const headers = ['NAME', 'STATUS', 'DISK', 'MEMORY (GB)']
  if (rows.length === 0) {
    out(headers.join('   '))
    return
  }

  const widths = headers.map((header, i) => Math.max(
    header.length,
    ...rows.map((row) => [row.name, row.status, row.disk, row.memory][i].length)
  ))

  const format = (row) => {
    const cells = [row.name, row.status, row.disk, row.memory]
    return cells.map((cell, j) => cell.padEnd(widths[j])).join('   ').trimEnd()
  }

  out(headers.map((header, i) => header.padEnd(widths[i])).join('   ').trimEnd())
  for (const row of rows) {
    out(format(row))
  }
}
