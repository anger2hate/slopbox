import {projectDiskAndMemory} from '#runner/lib/usage.js'
import * as report from '#runner/actions/reports/list.js'
import {resolveBoxes} from '#runner/resolvers/boxes.js'

export async function list({all = false, quiet = false} = {}) {
  const boxes = await resolveBoxes({all})
  if (quiet) {
    report.names(boxes)
    return
  }

  // Print the header, then probe each box in turn and emit its row the moment it is ready
  const widths = report.columnWidths(boxes)
  report.header(widths)

  for (const box of boxes) {
    const {diskBytes, memoryBytes} = await projectDiskAndMemory(box.Name)
    report.row({
      name: box.Name,
      status: box.Status || '-',
      diskBytes,
      memoryBytes
    }, widths)
  }
}
