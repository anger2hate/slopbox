// Reports duplicate mapping keys in YAML. This lives outside ESLint because `yaml-eslint-parser` throws a fatal error on the first duplicate key (before any rule runs), so we re-parse with `yaml`, which reports all duplicates via `Document.errors` entries with code `DUPLICATE_KEY`.
import {readFileSync} from 'node:fs'
import {parseDocument} from 'yaml'

/**
 * Check one YAML file for duplicate keys. Returns an array of problem descriptors.
 * @param {string} filePath
 * @returns {{line: number, col: number, key: string}[]}
 */
export function checkDuplicateKeys(filePath) {
  const text = readFileSync(filePath, 'utf8')
  let doc
  try {
    doc = parseDocument(text)
  } catch {
    // Unparseable YAML is ESLint's job; skip it here.
    return []
  }

  const problems = []
  for (const err of doc.errors) {
    if (err.code !== 'DUPLICATE_KEY') continue
    const line = err.linePos?.[0]?.line ?? 1
    const col = err.linePos?.[0]?.col ?? 1
    problems.push({line, col, key: extractKeyAtLine(text, line)})
  }
  return problems
}

// Best-effort extraction of the key text on the given 1-based line (e.g. "a" from "a: 2").
function extractKeyAtLine(text, line) {
  const raw = text.split('\n')[line - 1] ?? ''
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('- ')) {
    const rest = trimmed.slice(2)
    const colon = rest.indexOf(':')
    return colon === -1 ? rest.trim() : rest.slice(0, colon).trim()
  }
  const colon = trimmed.indexOf(':')
  if (colon === -1) return trimmed.trim()
  return trimmed.slice(0, colon).trim()
}
