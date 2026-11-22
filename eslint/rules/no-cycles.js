// Flag import cycles among repo files; resolves `#` aliases and relative paths; bare/node: ignored.

import {readFileSync, readdirSync} from 'node:fs'
import {dirname, isAbsolute, join, resolve} from 'node:path'

// Resolved once at module load; the rule reports against the graph from this root.
const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), '../..')

const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
const IMPORTS = packageJson.imports ?? {}

// Map `#alias/sub/path` through the "imports" table, expanding `*` with the matched subpath.
function resolveAlias(source) {
  if (!source.startsWith('#')) return null
  for (const [alias, target] of Object.entries(IMPORTS)) {
    const star = alias.indexOf('*')
    if (star === -1) {
      if (source === alias) return target
      continue
    }
    const prefix = alias.slice(0, star)
    if (source.startsWith(prefix)) return target.replace('*', source.slice(prefix.length))
  }
  return null
}

// Specifier → absolute project path, or null when external (bare/node:) and outside the graph.
function resolveSpecifier(source, fromFile) {
  if (source.startsWith('#')) {
    const mapped = resolveAlias(source)
    if (mapped === null) return null
    return isAbsolute(mapped) ? mapped : resolve(REPO_ROOT, mapped)
  }
  if (source.startsWith('.')) return resolve(dirname(fromFile), source)
  return null
}

const IMPORT_RE = /\bfrom\s+(['"])(.*?)\1|\bimport\s*(?:[^'"]*?\s+from\s+)?(['"])(.*?)\3/g

// Import edges (resolved target → line) so a reported cycle points at the exact import line.
function importEdges(sourceText, file) {
  const edges = new Map() // specifier -> {line}
  for (const m of sourceText.matchAll(IMPORT_RE)) {
    const spec = m[2] ?? m[4]
    if (!spec) continue
    const target = resolveSpecifier(spec, file)
    if (target === null) continue
    const line = sourceText.slice(0, m.index).split('\n').length
    edges.set(target, line)
  }
  return edges
}

const WALK_ROOTS = ['bin', 'runner', 'docker/guard', 'test', 'eslint']
const IGNORE_DIRS = new Set(['node_modules', '.git', '.slopbox', 'build', 'dist'])

// Enumerate every .js file under the walk roots (absolute paths).
function listFiles() {
  const out = []
  const stack = WALK_ROOTS.map((r) => join(REPO_ROOT, r))
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, {withFileTypes: true})
    } catch {
      continue
    }
    for (const entry of entries) {
      if (IGNORE_DIRS.has(entry.name)) continue
      const p = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(p)
      else if (entry.name.endsWith('.js')) out.push(p)
    }
  }
  return out
}

// Whole-repo graph + cycle list, computed once and cached across linted files.
let CACHE = null

function analyze() {
  if (CACHE) return CACHE

  const files = listFiles()
  const graph = new Map()   // file -> Map(target -> line)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const edges = importEdges(text, file)
    // Drop edges whose target was not itself walked (aliases pointing elsewhere).
    const known = [...edges.entries()].filter(([target]) => files.includes(target))
    graph.set(file, new Map(known))
  }

  const cycles = new Map() // file -> array of {path, line} (edges on that file closing a cycle)
  const visiting = new Set()
  const done = new Set()

  const visit = (node, stack) => {
    if (visiting.has(node)) {
      const idx = stack.indexOf(node)
      if (idx === -1) return
      const cycleNodes = stack.slice(idx).concat(node)
      const closer = stack.at(-1) ?? node // the node whose import closes the loop
      const cyclePath = cycleNodes.map((p) => p.slice(REPO_ROOT.length + 1)).join(' -> ')
      const edges = graph.get(closer) ?? new Map()
      // The edge out of `closer` that points back into the cycle; fall back to line 1.
      let line = 1
      for (const [t, l] of edges) {
        if (cycleNodes.includes(t)) {
          line = l
          break
        }
      }
      const list = cycles.get(closer) ?? []
      list.push({path: cyclePath, line})
      cycles.set(closer, list)
      return
    }
    if (done.has(node)) return
    visiting.add(node)
    stack.push(node)
    for (const dep of graph.get(node)?.keys() ?? []) visit(dep, stack)
    stack.pop()
    visiting.delete(node)
    done.add(node)
  }

  for (const node of graph.keys()) visit(node, [])

  CACHE = {graph, cycles}
  return CACHE
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow import cycles between project files'
    },
    schema: [],
    messages: {
      cycle: 'Import cycle detected: {{path}}'
    }
  },

  create(context) {
    const filename = resolve(context.physicalFilename ?? context.filename ?? '')

    return {
      'Program:exit'() {
        const {cycles} = analyze()
        for (const report of cycles.get(filename) ?? []) {
          context.report({
            loc: {start: {line: report.line, column: 0}},
            messageId: 'cycle',
            data: {path: report.path}
          })
        }
      }
    }
  }
}
