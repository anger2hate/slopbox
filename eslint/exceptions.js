
export default [{
  files: ['eslint.config.js', 'eslint/**/*.js'],
  rules: {
    'n/no-unpublished-import': 'off'
  }
}, {
  files: ['**/*.test.js'],
  rules: {
    'n/no-unpublished-import': 'off'
  }
}]