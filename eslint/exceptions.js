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
    files: ['bin/slopbox.js', 'runner/util/logger.js', 'docker/guard/server.js', 'docker/guard/services/dns-server.js', 'docker/guard/util/logger.js'],
    rules: {
      'no-console': 'off'
    }
  }, {
    files: ['docker/guard/**/*.js'],
    rules: {
      // The guard is a standalone package whose deps install into docker/guard/node_modules at build time, not the repo root.
      'n/no-missing-import': 'off',
      'n/no-unpublished-import': 'off',
      // The guard is a standalone package with its own package.json; its internal cross-folder imports (services/ → util/) legitimately use ../ (no `#guard/*` self-alias is available inside a nested package).
      'no-restricted-imports': 'off'
    }
  }]