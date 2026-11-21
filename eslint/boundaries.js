import boundaries from 'eslint-plugin-boundaries'

import {fileURLToPath} from 'node:url'

/* Path to the custom `#`-alias resolver (eslint/import-resolver.js). The stock node
   resolver does not understand package.json "imports", so #runner/* etc. would resolve
   to nothing and the plugin would see every dependency target as "unknown". */
const aliasResolver = fileURLToPath(new URL('./import-resolver.js', import.meta.url))

/* Architecture boundaries: classify the repo's layers and declare who may depend on whom.

   Layers (elements, matched by folder):
     actions   runner/actions/    commander handlers — resolve via resolvers, then run their own domain code; depends on resolvers + agent + lib + util + wrappers + config
     resolvers runner/resolvers/  read-only fact resolution (CLI/config/runtime → box) — depends on resolvers + config + util + wrappers (NEVER lib/actions/agent)
     lib       runner/lib/        domain logic — depends on config + util + wrappers (NEVER lib)
     agent     runner/agent/      dsh agent integration — depends on lib + config + util + wrappers
     wrappers  runner/wrappers/   git/docker/openssl process wrappers — depends on util
     util      runner/util/       leaf helpers — depends only on node: builtins
     guard     docker/guard/      standalone package — isolated from the runner

   File categories (single files too small to be an element folder):
     cli          bin/slopbox.js           CLI entrypoint — depends on actions + config + util
     lib-config   runner/lib/config.js     raw config.yaml read/write surface (readConfig/writeConfig) — depends on util
     barrel       runner/actions/index.js  CLI import surface — a flat re-export of the actions
     test         test/** and *.test.js — may import anything (only these may import #guard/*)

   `checkInternals: true` makes same-element edges (lib→lib, guard→guard, …) subject to
   the policies instead of silently allowed, so "lib modules never import each other" is
   actually enforced rather than merely documented. */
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
  // The CLI is a single file (bin/slopbox.js), so it is a file category, not a folder element — this keeps it distinct from docker/guard/bin (the guard's process scripts, part of `guard`).
  {pattern: 'bin/slopbox.js', category: 'cli'},
  {pattern: 'runner/lib/config.js', category: 'lib-config'},
  {pattern: 'runner/actions/index.js', category: 'barrel'},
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

        // actions (commander handlers) resolve via resolvers, then run their code; they reach resolvers/agent/lib/util/wrappers/config, never each other.
        {from: {element: {type: 'actions'}}, allow: {to: {element: {types: ['resolvers', 'agent', 'lib', 'util', 'wrappers']}}}},
        {from: {element: {type: 'actions'}}, allow: {to: {file: {categories: ['lib-config']}}}},

        // The CLI import barrel (runner/actions/index.js) is a flat re-export of the actions.
        {from: {file: {categories: ['barrel']}}, allow: {to: {element: {types: ['actions']}}}},

        // resolvers only resolve facts: they reach util/wrappers plus their own layer, but NEVER lib (provisioning/domain logic), actions, or agent (they sit below the action layer).
        {from: {element: {type: 'resolvers'}}, allow: {to: {element: {types: ['resolvers', 'util', 'wrappers']}}}},
        {from: {element: {type: 'resolvers'}}, disallow: {to: {element: {types: ['lib', 'actions', 'agent']}}}, message: 'No resolvers→lib/actions/agent: resolvers only report facts and never depend on provisioning logic or higher layers'},
        // Narrow exception: resolvers may read the config file via the lib config surface (readConfig); validation stays the resolver's job.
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
