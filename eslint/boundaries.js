import boundaries from 'eslint-plugin-boundaries'

import {fileURLToPath} from 'node:url'

/* Path to the custom `#`-alias resolver (eslint/import-resolver.js). The stock node
   resolver does not understand package.json "imports", so #runner/* etc. would resolve
   to nothing and the plugin would see every dependency target as "unknown". */
const aliasResolver = fileURLToPath(new URL('./import-resolver.js', import.meta.url))

/* Architecture boundaries: classify the repo's layers and declare who may depend on whom.

   Layers (elements, matched by folder):
     cli      bin/               CLI entrypoint — depends on actions + util
     actions  runner/actions/    command verbs — depends on util + wrappers + lib
     lib      runner/lib/        domain logic — depends on lib + util + wrappers
     wrappers runner/wrappers/   git/docker process wrappers — depends on util
     util     runner/util/       leaf helpers — depends only on node: builtins
     guard    docker/guard/      standalone package — isolated from the runner

   File categories:
     test     test/** and *.test.js — may import anything (only these may import #guard/*) */
const ELEMENTS = [
  {type: 'cli', pattern: 'bin'},
  {type: 'actions', pattern: 'runner/actions'},
  {type: 'lib', pattern: 'runner/lib'},
  {type: 'wrappers', pattern: 'runner/wrappers'},
  {type: 'util', pattern: 'runner/util'},
  {type: 'guard', pattern: 'docker/guard'}
]

const FILES = [
  {pattern: 'test/**/*', category: 'test'},
  {pattern: '**/*.test.js', category: 'test'}
]

const TYPES = ['cli', 'actions', 'lib', 'wrappers', 'util', 'guard']

export default {
  files: ['**/*.js'],

  plugins: {
    boundaries
  },

  settings: {
    'boundaries/elements': ELEMENTS,
    'boundaries/files': FILES,
    'boundaries/include': [
      'runner/**/*.js',
      'docker/guard/**/*.js',
      'bin/**/*.js',
      'test/**/*.js'
    ],
    // Vendored deps are not a layer — keep them from masquerading as `guard`.
    'boundaries/ignore': ['**/node_modules/**'],
    // `#runner/*` etc. are package.json "imports" subpath aliases; resolve them to real paths.
    'import/resolver': {
      [aliasResolver]: {},
      node: {
        extensions: ['.js']
      }
    }
  },

  rules: {
    'boundaries/dependencies': [2, {
      default: 'disallow',
      policies: [
        // util is a leaf.
        {from: {element: {type: 'util'}}, allow: {to: {element: {types: []}}}},
        // wrappers may reach into util.
        {from: {element: {type: 'wrappers'}}, allow: {to: {element: {types: ['util']}}}},
        // lib may reach util + wrappers + its own layer.
        {from: {element: {type: 'lib'}}, allow: {to: {element: {types: ['lib', 'util', 'wrappers']}}}},
        // actions may reach util + wrappers + lib.
        {from: {element: {type: 'actions'}}, allow: {to: {element: {types: ['util', 'wrappers', 'lib']}}}},
        // The CLI may reach actions + util.
        {from: {element: {type: 'cli'}}, allow: {to: {element: {types: ['actions', 'util']}}}},
        // The guard is standalone: it imports only from within itself (relative ./), never the runner.
        {from: {element: {type: 'guard'}}, allow: {to: {element: {types: ['guard']}}}},
        // Tests may import from any layer...
        {from: {file: {categories: ['test']}}, allow: {to: {element: {types: TYPES}}}},
        // ...and from other test files / fixtures.
        {from: {file: {categories: ['test']}}, allow: {to: {file: {categories: ['test']}}}}
      ]
    }]
  }
}
