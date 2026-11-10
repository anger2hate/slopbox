import {isBoxProject} from '#runner/resolvers/name.js'
import {composeLs} from '#runner/wrappers/docker.js'

// Enumerate the box stacks on this machine (a runtime-facts input, not a path). `all` includes stopped projects; the result is filtered to slopbox stacks only.
export async function resolveBoxes({all = false} = {}) {
  const stacks = await composeLs({all})
  return stacks.filter((stack) => isBoxProject(stack.Name))
}
