import {formatBytes, formatMemoryGB} from '#runner/util/format.js'
import {output, styleOut} from '#runner/util/renderer.js'

/*
 * Streaming table: the action prints the header immediately, then each box row as soon as its
 * docker/store probe resolves. cli-table3 aligns all columns in one buffered pass, so it cannot
 * stream; instead we pad each cell to a pre-computed column width and emit one `output.line` per
 * row. NAME/STATUS widths come from the boxes themselves (known before any probe runs); the two
 * numeric columns (DISK, MEMORY) use fixed widths so a late value never reflows earlier rows.
 *
 * Column layout mirrors the old cli-table3 table: left-aligned cells, a three-space gutter,
 * trailing whitespace trimmed. Padding is applied to the plain text *before* any color, so
 * ANSI escapes never distort the column alignment.
 */

// Fixed field widths for the two numeric columns (MEMORY matches its 11-char header).
const DISK_WIDTH = 8
const MEMORY_WIDTH = 11
const GUTTER = '   '

const HEADERS = ['NAME', 'STATUS', 'DISK', 'MEMORY (GB)']

export function names(boxes) {
  for (const box of boxes) {
    output.line(box.Name)
  }
}

// Column widths: NAME/STATUS fit the widest cell, DISK/MEMORY use their fixed fields.
export function columnWidths(boxes) {
  const nameWidth = Math.max(HEADERS[0].length, ...boxes.map((b) => b.Name.length))
  const statusWidth = Math.max(HEADERS[1].length, ...boxes.map((b) => String(b.Status ?? '-').length))
  return [nameWidth, statusWidth, DISK_WIDTH, MEMORY_WIDTH]
}

function pad(cell, width) {
  return String(cell).padEnd(width)
}

export function header(widths) {
  const cells = HEADERS.map((h, i) => styleOut.key(pad(h, widths[i])))
  output.line(cells.join(GUTTER).trimEnd())
}

export function row({name, status, diskBytes, memoryBytes}, widths) {
  const cells = [
    pad(name, widths[0]),
    statusCell(pad(status, widths[1])),
    pad(formatBytes(diskBytes), widths[2]),
    pad(formatMemoryGB(memoryBytes), widths[3])
  ]
  output.line(cells.join(GUTTER).trimEnd())
}

// Color STATUS: green running, red stopped, else dim. Caller pads first so ANSI wraps a fixed field
function statusCell(padded) {
  if (/^running/.test(padded)) return styleOut.running(padded)
  if (/^(exited|stopped|dead|failed|created|paused)/.test(padded)) return styleOut.stopped(padded)
  return styleOut.dim(padded)
}
