// Central logging sink for slopbox. Actions import `out` instead of calling console.log directly, so the eslint no-console rule only needs to be disabled here.
export function out(...args) {
  console.log(...args)
}
