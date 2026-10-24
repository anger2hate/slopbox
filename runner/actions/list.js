import {composeLs, projectDiskAndMemory, isBoxProject} from '#runner/lib/compose.js'
import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {out} from '#runner/util/logger.js'

// Enumerate box stacks on this machine. `ls` / `resources` / `log` are injectable for tests.
export async function list({all = false, quiet = false, ls = composeLs, resources = projectDiskAndMemory, log = out} = {}) {
  const stacks = await ls({all})
  const boxes = stacks.filter((stack) => isBoxProject(stack.Name))

  if (quiet) {
    for (const box of boxes) {
      log(box.Name)
    }
    return
  }

  // Resolve usage before rendering so columns line up regardless of probe time.
  const rows = []
  for (const box of boxes) {
    const {diskBytes, memoryBytes} = await resources(box.Name)
    rows.push({
      name: box.Name,
      status: box.Status || '-',
      disk: formatBytes(diskBytes),
      memory: formatMemoryGB(memoryBytes)
    })
  }

  const headers = ['NAME', 'STATUS', 'DISK', 'MEMORY (GB)']
  if (rows.length === 0) {
    log(headers.join('   '))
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

  log(headers.map((header, i) => header.padEnd(widths[i])).join('   ').trimEnd())
  for (const row of rows) {
    log(format(row))
  }
}
