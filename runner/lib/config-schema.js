import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

import Ajv from 'ajv'

import {readConfig} from '#runner/config.js'

/*
 * Validation surface for `.slopbox/config.yml`. This is the chokepoint between
 * initial setup (parse config.yml, assemble defaults, and CLI flags) and what the
 * actions do. File config and flag config merge into the same object and go through
 * `validateConfig` here — one door.
 */

const SCHEMA_PATH = fileURLToPath(new URL('../config.schema.json', import.meta.url))

let _validate = null

/* Load + compile the schema once; returns the compiled validator. */
async function compiler() {
  if (_validate) return _validate
  const schema = JSON.parse(await readFile(SCHEMA_PATH, 'utf8'))
  const ajv = new Ajv({allErrors: true, useDefaults: true, strict: true})
  _validate = ajv.compile(schema)
  return _validate
}

/*
 * Validate a raw config object against config.schema.json.
 * Returns {valid, config, errors}:
 *   - valid:   boolean
 *   - config:  the defaults-filled object (only meaningful when valid),
 *              or null
 *   - errors:  printable lines ([]) — see configErrors
 */
export async function validateConfig(data) {
  const validate = await compiler()
  const input = data && typeof data === 'object' ? data : {}
  const valid = validate(input)
  return valid
    ? {valid: true, config: input, errors: []}
    : {valid: false, config: null, errors: configErrors(validate.errors)}
}

// Map ajv error objects to printable lines like "services.deepinfra/endpoint: must be string".
export function configErrors(errors) {
  if (!Array.isArray(errors)) return []
  return errors.map((err) => {
    const where = err.instancePath ? err.instancePath.slice(1).replace(/\//g, '.') : '(root)'
    const msg = err.message ?? 'invalid'
    return `${where}: ${msg}`
  })
}

// Reads <box>/.slopbox/config.yml and schema-validates it: {} when absent/empty, else the defaults-filled config — or throws (fail closed) on an invalid config.yml.
export async function readValidatedConfig(boxPath) {
  const raw = await readConfig(boxPath)
  if (raw === null || raw === undefined) return {}
  if (Array.isArray(raw)) return {}
  const {valid, config, errors} = await validateConfig(raw)
  if (!valid) {
    const lines = errors.map((line) => `  - ${line}`).join('\n')
    throw new Error(`invalid .slopbox/config.yml:\n${lines}`)
  }
  return config
}
