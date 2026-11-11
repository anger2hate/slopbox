// On-disk layout constants for a box's durable state. `configDir` derives <box>/.slopbox from a path string or `box.path`, so lib/agent/resolvers don't import the path-helper layer.

import {join} from 'node:path'

export const CONFIG_DIR = '.slopbox'
export const CONFIG_FILE = 'config.yml'
export const CLONE_DIR = 'agent-repo'

// <box>/.slopbox root: accepts a raw path string or an object carrying `.path`.
export function configDir(box) {
  const root = typeof box === 'string' ? box : box.path
  return join(root, CONFIG_DIR)
}
