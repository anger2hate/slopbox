import {composeLs} from '#runner/wrappers/docker.js'

// Every box's compose project name starts with `slopbox_` (see projectName in host.js); `slopbox list` matches this shape so it only reports box stacks, never unrelated projects.
export const PROJECT_NAME_PATTERN = /^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/

// True when `name` looks like one of our box project names.
export function isBoxProject(name) {
  return PROJECT_NAME_PATTERN.test(name)
}

// Enumerate the box stacks on this machine (a runtime-facts input, not a path). `all` includes stopped projects; the result is filtered to slopbox stacks only.
export async function resolveBoxes({all = false} = {}) {
  const stacks = await composeLs({all})
  return stacks.filter((stack) => isBoxProject(stack.Name))
}
