'use strict'

import merge from 'deepmerge'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'

const ajv = new Ajv()
addFormats(ajv)

const namespaces = {}

const toJsonPath = (instancePath) => {
  if (!instancePath) return '$'

  return '$' + instancePath
    .split('/')
    .map(segment => {
      if (!segment) return ''
      // If the segment is a number, wrap it in brackets [0], otherwise prefix with a dot .property
      return /^\d+$/.test(segment) ? `[${segment}]` : `.${segment}`
    })
    .join('')
}

const getSubmittedValue = (obj, path) => {
  if (!path) return obj
  const segments = path.split('/').filter(Boolean)
  return segments.reduce((acc, segment) => {
    return acc && acc[segment] !== undefined ? acc[segment] : undefined
  }, obj)
}

class SchemaNamespace {
  constructor (namespace) {
    this.namespace = namespace
    this.schemas = {}
    this.validations = {}
  }
  get(name) {
    return this.schemas[name]
  }
  set(name, schema) {
    this.schemas[name] = schema
  }
  update(name, updates, options) {
    this.schemas[name] = merge(this.schemas[name], updates, options)
  }
  validate (name, validation) {
    this.validations[name] = validation
  }
  flush() {
    this.schemas = {}
    this.validations = {}
  }
  check(name, data, options) {
    const schema = this.schemas[name] || namespaces['common'].schemas[name]
    if (!schema) throw new Error('json-schema-not-found', {name: this.name, schemaName: name})
    const {message, ...mergeOptions} = (options && typeof options === 'object') ? options : {}
    let transformed = schema
    if (Object.keys(mergeOptions).length) {
      transformed = merge(transformed, mergeOptions)
    }
    const checked = ajv.validate(transformed, data)
    if (!checked) {
      const errors = []
      for (const error of ajv.errors) {
        let submitted = getSubmittedValue(data, error.instancePath)

        // Preserve your array-unwrapping logic if the specific bad value is a single-item array
        if (Array.isArray(submitted) && submitted.length === 1) {
          submitted = submitted[0]
        }
        errors.push({
          location: toJsonPath(error.instancePath),
          submitted,
          message: error.message,
          keyword: error.keyword,
          params: error.params
        })
      }
      const lines = errors.map((e) => {
        const where = e.location ? e.location.replace(/^\$/, '').replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '') : '(root)'
        return `  - ${where || '(root)'}: ${e.message ?? e.keyword ?? 'invalid'}`
      }).join('\n')
      const err = new Error(message ? `${message}:\n${lines}` : `type-check-failed (${this.namespace}/${name})`)
      err.errors = errors
      throw err
    }
    if (this.validations[name]) {
      for (const code in this.validations[name]) {
        const isValid = this.validations[name][code](data)
        if (!isValid) {
          const err = new Error('type-check-failed', {
            schemaName: name,
            name: this.name,
            validationName: code,
            details: ajv.errors, schema
          })
          throw err
        }
      }
    }
  }
}

export default {
  use: (name) => {
    if (!namespaces[name]) namespaces[name] = new SchemaNamespace(name)
    const schema = namespaces[name]
    return {
      get: (...args) => schema.get(...args),
      set: (...args) => schema.set(...args),
      update: (...args) => schema.update(...args),
      flush: (...args) => schema.flush(...args),
      validate: (...args) => schema.validate(...args),
      check: (...args) => schema.check(...args)
    }
  }
}
