import * as format from '#runner/util/format.js'
import * as renderer from '#runner/util/renderer.js'

/*
 * Streaming table: the action prints the header immediately, then each box row as soon as its
 * docker/store probe resolves (probes run sequentially so rows visibly stream one-by-one).
 * cli-table3 aligns all columns in one buffered pass, so it cannot stream; instead we pad each
 * cell to a pre-computed column width and emit one `output.line` per row. NAME/STATUS widths come
 * from the boxes themselves (known before any probe runs); the two numeric columns (DISK, MEMORY)
 * use fixed widths so a late value never reflows earlier rows.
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

// The compose project prefix we drop from displayed names (see resolvers/host.js).
const PROJECT_PREFIX = 'slopbox_'

// Strip the redundant `slopbox_` compose prefix for display; probing still uses the full name.
export function displayName(name) {
  return String(name).startsWith(PROJECT_PREFIX) ? String(name).slice(PROJECT_PREFIX.length) : name
}

export function startCollectingUsage() {
  renderer.startSpinner('collecting box usage')
}

export function stopCollectingUsage() {
  renderer.stopSpinner()
}

export function names(boxes) {
  for (const box of boxes) {
    renderer.output.line(displayName(box.Name))
  }
}

// Column widths: NAME/STATUS fit the widest (displayed) cell, DISK/MEMORY use their fixed fields.
export function columnWidths(boxes) {
  const nameWidth = Math.max(HEADERS[0].length, ...boxes.map((b) => displayName(b.Name).length))
  const statusWidth = Math.max(HEADERS[1].length, ...boxes.map((b) => String(b.Status ?? '-').length))
  return [nameWidth, statusWidth, DISK_WIDTH, MEMORY_WIDTH]
}

function pad(cell, width) {
  return String(cell).padEnd(width)
}

export function header(widths) {
  const cells = HEADERS.map((h, i) => renderer.styleOut.key(pad(h, widths[i])))
  renderer.output.line(cells.join(GUTTER).trimEnd())
}

export function row({name, status, diskBytes, memoryBytes}, widths) {
  const cells = [
    pad(displayName(name), widths[0]),
    statusCell(pad(status, widths[1])),
    pad(format.formatBytes(diskBytes), widths[2]),
    pad(format.formatMemoryGB(memoryBytes), widths[3])
  ]
  renderer.output.line(cells.join(GUTTER).trimEnd())
}

// Color STATUS: green running, red stopped, else dim. Caller pads first so ANSI wraps a fixed field
function statusCell(padded) {
  if (/^running/.test(padded)) return renderer.styleOut.running(padded)
  if (/^(exited|stopped|dead|failed|created|paused)/.test(padded)) return renderer.styleOut.stopped(padded)
  return renderer.styleOut.dim(padded)
}
