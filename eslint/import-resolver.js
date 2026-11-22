// Resolves package.json "imports" aliases (#runner/*, ...) that the stock node resolver can't.
import {readFileSync} from 'node:fs'
import {dirname, isAbsolute, join, resolve as resolvePath} from 'node:path'
import {fileURLToPath} from 'node:url'

export const interfaceVersion = 2

// Repo root: this file lives at <repo>/eslint/import-resolver.js.
const REPO_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')

const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
const imports = packageJson.imports ?? {}

// Map `#alias/sub/path` through the "imports" table, expanding `*` with the matched subpath.
function resolveAlias(source) {
  if (!source.startsWith('#')) return null

  for (const [alias, target] of Object.entries(imports)) {
    const star = alias.indexOf('*')
    if (star === -1) {
      // Exact mapping.
      if (source === alias) return target
      continue
    }
    const prefix = alias.slice(0, star)
    if (source.startsWith(prefix)) {
      const rest = source.slice(prefix.length)
      return target.replace('*', rest)
    }
  }
  return null
}

export function resolve(source, file, config) {
  const mapped = resolveAlias(source)
  if (mapped === null) return {found: false}

  const target = isAbsolute(mapped) ? mapped : resolvePath(REPO_ROOT, mapped)
  return {found: true, path: target}
}
