import {projectDiskAndMemory} from '#runner/lib/usage.js'
import * as report from '#runner/actions/reports/list.js'
import {resolveBoxes} from '#runner/resolvers/boxes.js'

export async function list({all = false, quiet = false} = {}) {
  const boxes = await resolveBoxes({all})
  if (quiet) {
    report.names(boxes)
    return
  }

  // Print the header immediately, then stream each row as its own probe resolves.
  const widths = report.columnWidths(boxes)
  report.header(widths)

  // Fire every probe concurrently and emit each row the moment it resolves.
  await Promise.all(boxes.map(async (box) => {
    const {diskBytes, memoryBytes} = await projectDiskAndMemory(box.Name)
    report.row({
      name: box.Name,
      status: box.Status || '-',
      diskBytes,
      memoryBytes
    }, widths)
  }))
}
