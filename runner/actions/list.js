import {composeLs, projectDiskAndMemory, isBoxProject} from '#runner/lib/compose.js'
import {formatBytes, formatMemoryGB} from '#runner/util/format.js'

// `slopbox list [--all] [--quiet]` — enumerate the box stacks on this machine.
//
// Default: a table (mirroring `docker compose ls` columns) with NAME, STATUS,
// plus DISK and MEMORY (GB) for each running box. `--all` also includes
// stopped/exited boxes. `--quiet` prints one project name per line for scripts.
//
// `ls`, `resources`, and `log` are injectable for tests; they default to the
// real composeLs / projectDiskAndMemory / console.log.
export async function list({all = false, quiet = false, ls = composeLs, resources = projectDiskAndMemory, log = console.log} = {}) {
  const stacks = await ls({all})
  const boxes = stacks.filter((stack) => isBoxProject(stack.Name))

  if (quiet) {
    for (const box of boxes) {
      log(box.Name)
    }
    return
  }

  // Resolve resource usage for each box before rendering, so the columns
  // line up regardless of how long each probe takes.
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
