import {isBoxProject} from '#runner/lib/box.js'
import {projectDiskAndMemory} from '#runner/lib/usage.js'
import {composeLs} from '#runner/wrappers/docker.js'
import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {out} from '#runner/util/logger.js'

// Enumerate box stacks on this machine.
export async function list({all = false, quiet = false} = {}) {
  const stacks = await composeLs({all})
  const boxes = stacks.filter((stack) => isBoxProject(stack.Name))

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
