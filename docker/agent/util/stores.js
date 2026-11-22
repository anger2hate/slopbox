/*
 * Per-file credential-store reading and serialization. Each placement targets a file whose
 * format is named by `agent.type` (or inferred from its extension) and is independent of where
 * the *real* credential was retrieved (`host.type`):
 *   - `yaml`/`yml` — a {version, refs} store (the default dsh store), dotted `name` paths.
 *   - `json`      — a JSON object, dotted `name` paths.
 *   - `env`       — a flat `KEY=value` dotenv file, `name` is the bare variable name.
 * YAML/JSON inputs are parsed with the `yaml` package; dotenv files parse with `dotenv`.
 */

import {readFileSync} from 'node:fs'

import dotenv from 'dotenv'
import {parse} from 'yaml'

// Resolve a target file's format: explicit agent.type, else extension (.json/.env, default yaml).
export function detectType(type, path) {
  if (type === 'yaml' || type === 'yml' || type === 'json' || type === 'env') return type
  if (typeof path === 'string' && /\.(json|env)$/i.test(path)) {
    return /\.json$/i.test(path) ? 'json' : 'env'
  }
  return 'yaml'
}

// Parse a yaml doc, or {} when absent/empty and null when unparseable/missing (required).
export function readDoc(file, {required = false} = {}) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return required ? null : {}
  }
  try {
    const doc = parse(text)
    return doc && typeof doc === 'object' ? doc : {}
  } catch {
    return null // unparseable: treat as "leave it alone" upstream
  }
}

// Read (or initialize) a yaml/json store for merging fakes; ensure the {version, refs} shape.
export function readStore(file, type) {
  const doc = readDoc(file, {required: true})
  let store = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}
  if (type === 'yaml' || type === 'yml') {
    if (typeof store.refs !== 'object' || store.refs === null || Array.isArray(store.refs)) {
      store.refs = {}
    }
    store.version = store.version ?? 1
  }
  return store
}

// Reads an env file as a flat object via `dotenv.parse`, or {} when the file is absent/unreadable.
export function readEnvStore(file) {
  try {
    return dotenv.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

// Serialize a flat object as KEY=value lines (base64url fake values need no quoting).
export function stringifyEnv(obj) {
  return Object.entries(obj).map(([key, value]) => `${key}=${value}`).join('\n') + '\n'
}
