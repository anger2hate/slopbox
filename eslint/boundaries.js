import boundaries from 'eslint-plugin-boundaries'

import {fileURLToPath} from 'node:url'

/* Path to the custom `#`-alias resolver (eslint/import-resolver.js). The stock node
   resolver does not understand package.json "imports", so #runner/* etc. would resolve
   to nothing and the plugin would see every dependency target as "unknown". */
const aliasResolver = fileURLToPath(new URL('./import-resolver.js', import.meta.url))

/* Layer map for the dependency policies below; checkInternals checks same-layer edges too.
     actions   runner/actions/    handlers → reports, resolvers, agent, lib, util, wrappers, config
     resolvers runner/resolvers/  read-only fact resolution (never lib/actions/agent)
     lib       runner/lib/        domain logic (never lib→lib)
     agent     runner/agent/      dsh agent integration
     wrappers  runner/wrappers/   git/docker/openssl process wrappers
     util      runner/util/       leaf helpers
     guard     docker/guard/      standalone package
   File categories: cli=bin/slopbox.js, lib-config=runner/lib/config.js,
   barrel=runner/actions/index.js, action-report=runner/actions/reports/*.js,
   test=test/**+*.test.js (may import anything). */
const ELEMENTS = [
  {type: 'actions', pattern: 'runner/actions'},
  {type: 'resolvers', pattern: 'runner/resolvers'},
  {type: 'lib', pattern: 'runner/lib'},
  {type: 'agent', pattern: 'runner/agent'},
  {type: 'wrappers', pattern: 'runner/wrappers'},
  {type: 'util', pattern: 'runner/util'},
  {type: 'guard', pattern: 'docker/guard'}
]

const FILES = [
  // The CLI is a single file, hence a file category — distinct from docker/guard/bin (part of guard).
  {pattern: 'bin/slopbox.js', category: 'cli'},
  {pattern: 'runner/lib/config.js', category: 'lib-config'},
  {pattern: 'runner/actions/index.js', category: 'barrel'},
  {pattern: 'runner/actions/reports/*.js', category: 'action-report'},
  {pattern: 'test/**/*', category: 'test'},
  {pattern: '**/*.test.js', category: 'test'}
]

const TYPES = ['actions', 'resolvers', 'lib', 'agent', 'wrappers', 'util', 'guard']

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
      checkInternals: true,
      policies: [
        // util is a leaf.
        {from: {element: {type: 'util'}}, allow: {to: {element: {types: []}}}},

        // config read/write surface (runner/lib/config.js) only reaches into util.
        {from: {file: {categories: ['lib-config']}}, allow: {to: {element: {types: ['util']}}}},

        // wrappers may reach into util.
        {from: {element: {type: 'wrappers'}}, allow: {to: {element: {types: ['util']}}}},

        // lib may reach util + wrappers + the config surface, but NEVER its own layer (no lib→lib).
        {from: {element: {type: 'lib'}}, allow: {to: {element: {types: ['util', 'wrappers']}}}},
        {from: {element: {type: 'lib'}}, allow: {to: {file: {categories: ['lib-config']}}}},
        {from: {element: {type: 'lib'}}, disallow: {to: {element: {types: ['lib']}}}, message: 'No lib→lib dependencies: lib modules must not import one another'},

        // agent (dsh integration) composes lib + util + wrappers + config surface.
        {from: {element: {type: 'agent'}}, allow: {to: {element: {types: ['lib', 'util', 'wrappers']}}}},
        {from: {element: {type: 'agent'}}, allow: {to: {file: {categories: ['lib-config']}}}},

        // Actions reach their reports and supporting layers, but never other action handlers.
        {from: {element: {type: 'actions'}}, allow: {to: {element: {types: ['resolvers', 'agent', 'lib', 'util', 'wrappers']}}}},
        {from: {element: {type: 'actions'}}, allow: {to: {file: {categories: ['lib-config', 'action-report']}}}},

        // The CLI import barrel (runner/actions/index.js) is a flat re-export of the actions.
        {from: {file: {categories: ['barrel']}}, allow: {to: {element: {types: ['actions']}}}},

        // resolvers only resolve facts: reach resolvers/util/wrappers, never lib/actions/agent.
        {from: {element: {type: 'resolvers'}}, allow: {to: {element: {types: ['resolvers', 'util', 'wrappers']}}}},
        {from: {element: {type: 'resolvers'}}, disallow: {to: {element: {types: ['lib', 'actions', 'agent']}}}, message: 'No resolvers→lib/actions/agent: resolvers only report facts and never depend on provisioning logic or higher layers'},
        // Exception: resolvers may use the lib-config surface (readConfig); validation stays theirs.
        {from: {element: {type: 'resolvers'}}, allow: {to: {file: {categories: ['lib-config']}}}},

        // The CLI may reach actions + util + config surface.
        {from: {file: {categories: ['cli']}}, allow: {to: {element: {types: ['actions', 'util']}}}},
        {from: {file: {categories: ['cli']}}, allow: {to: {file: {categories: ['lib-config']}}}},

        // The guard is standalone: it imports only from within itself (relative ./), never the runner.
        {from: {element: {type: 'guard'}}, allow: {to: {element: {types: ['guard']}}}},

        // Tests may import from any layer, the CLI, and the config file...
        {from: {file: {categories: ['test']}}, allow: {to: {element: {types: TYPES}}}},
        {from: {file: {categories: ['test']}}, allow: {to: {file: {categories: ['cli', 'lib-config']}}}},
        // ...and from other test files / fixtures.
        {from: {file: {categories: ['test']}}, allow: {to: {file: {categories: ['test']}}}}
      ]
    }]
  }
}
