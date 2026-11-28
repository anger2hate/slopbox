import {projectDiskAndMemory} from '#runner/lib/usage.js'
import * as report from '#runner/actions/reports/list.js'
import {resolveBoxes} from '#runner/resolvers/boxes.js'

export async function list({all = false, quiet = false} = {}) {
  const boxes = await resolveBoxes({all})
  if (quiet) {
    report.names(boxes)
    return
  }

  // Resolve usage before rendering so columns line up regardless of probe time.
  const rows = []
  for (const box of boxes) {
    const {diskBytes, memoryBytes} = await projectDiskAndMemory(box.Name)
    rows.push({
      name: box.Name,
      status: box.Status || '-',
      diskBytes,
      memoryBytes
    })
  }

  report.table(rows)
}
