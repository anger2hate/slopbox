
export default [{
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
  files: ['bin/slopbox.js', 'lib/actions/**/*.js'],
  rules: {
    'no-console': 'off'
  }
}]