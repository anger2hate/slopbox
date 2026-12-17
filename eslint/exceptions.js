import {includeIgnoreFile} from 'eslint/config'
import {fileURLToPath} from 'node:url'

// Absolute path to the repo's .gitignore (one level up from this config directory).
const gitignorePath = fileURLToPath(new URL('../.gitignore', import.meta.url))

export default [
  // Include the gitignore patterns, resolving them relative to the .gitignore location
  includeIgnoreFile(gitignorePath, {gitignoreResolution: true})

  ,{
    files: ['eslint.config.js', 'eslint/**/*.js', 'vitest.config.js'],
    rules: {
      'n/no-unpublished-import': 'off'
    }
  }, {
    files: ['**/*.test.js', 'test/**/*.js'],
    rules: {
      'n/no-unpublished-import': 'off'
    }
  }, {
    files: ['bin/slopbox.js', 'docker/guard/server.js', 'docker/guard/services/dns-server.js', 'docker/guard/util/logger.js'],
    rules: {
      'no-console': 'off'
    }
  }, {
    files: ['docker/guard/**/*.js'],
    rules: {
      // Guard deps install into docker/guard/node_modules at build time, not the repo root.
      'n/no-missing-import': 'off',
      'n/no-unpublished-import': 'off',
      // Nested package: cross-folder imports legitimately use ../ (no #guard/* self-alias inside).
      'no-restricted-imports': 'off'
    }
  }, {
    files: ['docker/agent/**/*.js'],
    rules: {
      // Agent deps install into docker/agent/node_modules at build time, not the repo root.
      'n/no-missing-import': 'off',
      'n/no-unpublished-import': 'off',
      // Nested package: cross-folder imports legitimately use ../ (no #agent/* self-alias inside).
      'no-restricted-imports': 'off'
    }
  }, {
    // Branding client half runs in the DSH browser module loader (window + loader `require`).
    files: ['docker/agent/dsh/slopbox-branding/*.js'],
    languageOptions: {
      globals: {window: 'readonly', document: 'readonly'}
    }
  }]