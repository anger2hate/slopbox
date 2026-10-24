// Central logging sink for slopbox. Actions import `out`, `error`, and `warn` instead of calling console.* directly, so the eslint no-console rule only needs to be disabled here.
let enabled = true
let writeOut = (...args) => console.log(...args)
let writeErr = (...args) => console.error(...args)

// Toggle logging on/off (used by tests to silence output).
export function setEnabled(value) {
  enabled = value
}

// Swap the stdout sink (used by tests to capture output instead of printing).
export function setOutput(fn) {
  writeOut = fn
}

// Swap the stderr sink (used by tests to capture errors/warnings instead of printing).
export function setError(fn) {
  writeErr = fn
}

export function out(...args) {
  if (enabled) writeOut(...args)
}

export function error(...args) {
  if (enabled) writeErr(...args)
}

export function warn(...args) {
  if (enabled) writeErr(...args)
}
