import yml from 'eslint-plugin-yml'

import noConsecutiveComments from '#eslint/rules/no-consecutive-comments.js'

export default {
  files: ['**/*.yml', '**/*.yaml'],

  plugins: {
    yml,
    slopbox: {
      rules: {
        'no-consecutive-comments': noConsecutiveComments
      }
    }
  },

  language: 'yml/yaml',

  rules: {
    // Built-in correctness and style rules
    'yml/indent': ['error', 2],
    'yml/no-trailing-spaces': 'error',
    'yml/no-multiple-empty-lines': ['error', {max: 1}],
    'yml/no-empty-mapping-value': 'error',
    'yml/no-empty-key': 'error',

    // Custom rule: two or more consecutive comment lines must be consolidated
    'slopbox/no-consecutive-comments': 'error'
  }
}
