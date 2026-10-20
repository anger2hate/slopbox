import {includeIgnoreFile} from 'eslint/config'
import {fileURLToPath} from 'node:url'

// Get the absolute path to the repo's .gitignore (one level up from this
// config directory)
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
    files: ['bin/slopbox.js', 'runner/actions/**/*.js'],
    rules: {
      'no-console': 'off'
    }
  }]