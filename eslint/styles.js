import js from '@eslint/js'
import globals from 'globals'
import stylistic from '@stylistic/eslint-plugin'
import nodePlugin from 'eslint-plugin-n'

import noMultilineLineComments from '#eslint/rules/no-multiline-line-comments.js'
import noCycles from '#eslint/rules/no-cycles.js'
import commentMaxLength from '#eslint/rules/comment-max-length.js'

export default {
  files: ['**/*.js'],

  plugins: {
    '@stylistic': stylistic,
    'n': nodePlugin,
    'slopbox': {
      rules: {
        'no-multiline-line-comments': noMultilineLineComments,
        'no-cycles': noCycles,
        'comment-max-length': commentMaxLength
      }
    }
  },

  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    globals: {
      ...globals.node
    }
  },

  rules: {
    // Core recommended rules
    ...js.configs.recommended.rules,

    // Modern Node.js safety rules
    ...nodePlugin.configs['flat/recommended-module'].rules,

    'no-restricted-imports': [
      'error',
      {
        'patterns': [
          {
            'group': ['../**'],
            'message': 'No relative parent paths.'
          }
        ]
      }
    ],

    // 3. Modern stylistic rules
    '@stylistic/indent': ['error', 2, {
      VariableDeclarator: {var: 2, let: 2, const: 3}
    }],
    '@stylistic/linebreak-style': ['error', 'unix'],
    '@stylistic/quotes': ['error', 'single'],
    '@stylistic/semi': ['error', 'never'],
    '@stylistic/object-curly-spacing': ['error', 'never'],
    '@stylistic/no-multiple-empty-lines': ['error', {max: 1}],
    '@stylistic/no-trailing-spaces': 'error',
    '@stylistic/comma-dangle': ['error', 'never'],

    // Custom: multi-line `//` comments must be consolidated to one line
    'slopbox/no-multiline-line-comments': 'error',

    // Custom: no comment may exceed 100 characters
    'slopbox/comment-max-length': ['error', {max: 100}],

    // Custom: forbid import cycles between project files
    'slopbox/no-cycles': 'error',

    // Logic & code quality overrides
    'one-var': 0,
    'no-console': ['error', {allow: ['warn', 'error']}],
    'no-unused-vars': ['error', {args: 'none', varsIgnorePattern: '[iI]gnore'}],
    'no-shadow': ['error', {allow: ['done', 'next', 'err']}],

    // Node strictly requires file extensions on relative imports
    'n/file-extension-in-import': ['error', 'always'],

    'n/no-unsupported-features/node-builtins': [
      'error',
      {allowExperimental: true}
    ]
  }
}