import {statSync} from 'node:fs'
import {resolve} from 'node:path'

export function resolvePath(value) {
  return resolve(value)
}

export function isDirectory(value) {
  try {
    return statSync(value).isDirectory()
  } catch {
    return false
  }
}
