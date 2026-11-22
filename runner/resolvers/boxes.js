import {composeLs} from '#runner/wrappers/docker.js'

// Matches box compose names (see projectName in host.js), so `list` reports only slopbox stacks.
export const PROJECT_NAME_PATTERN = /^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/

// True when `name` looks like one of our box project names.
export function isBoxProject(name) {
  return PROJECT_NAME_PATTERN.test(name)
}

// Enumerates box stacks on this machine. `all` includes stopped; filtered to slopbox stacks only.
export async function resolveBoxes({all = false} = {}) {
  const stacks = await composeLs({all})
  return stacks.filter((stack) => isBoxProject(stack.Name))
}
