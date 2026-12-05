import {projectDiskAndMemory} from '#runner/lib/usage.js'
import * as report from '#runner/actions/reports/list.js'
import {resolveBoxes} from '#runner/resolvers/boxes.js'
import {startSpinner, stopSpinner} from '#runner/util/renderer.js'

// How long the spinner stays up even if the first result arrives instantly (ms).
const MIN_SPINNER_MS = 400

export async function list({all = false, quiet = false} = {}) {
  const boxes = await resolveBoxes({all})
  if (quiet) {
    report.names(boxes)
    return
  }

  // Fire every probe concurrently and emit the header plus each row as results land.
  const widths = report.columnWidths(boxes)

  // Animate while the first result is in flight, with a minimum visible duration.
  if (boxes.length > 0) startSpinner('collecting box usage')
  const startedAt = Date.now()
  let headerShown = false

  await Promise.all(boxes.map(async (box) => {
    const {diskBytes, memoryBytes} = await projectDiskAndMemory(box.Name)
    if (!headerShown) {
      headerShown = true
      const elapsed = Date.now() - startedAt
      const remainder = MIN_SPINNER_MS - elapsed
      if (remainder > 0) setTimeout(stopSpinner, remainder)
      else stopSpinner()
      report.header(widths)
    }
    report.row({
      name: box.Name,
      status: box.Status || '-',
      diskBytes,
      memoryBytes
    }, widths)
  }))
}
