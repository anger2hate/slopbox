// Central logging sink for slopbox. Actions import `out` instead of calling console.log directly, so the eslint no-console rule only needs to be disabled here.
let enabled = true
let write = (...args) => console.log(...args)

// Toggle logging on/off (used by tests to silence output).
export function setEnabled(value) {
  enabled = value
}

// Swap the sink (used by tests to capture output instead of printing).
export function setOutput(fn) {
  write = fn
}

export function out(...args) {
  if (enabled) write(...args)
}
