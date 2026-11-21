import types from './lib/index.js'

const {set} = types.use('config')

// A mount (extra) or the workdir (primary) mode enum — `dir` is an explicitly declared plain directory; `repo` carries a `.git`.
const modeProperty = {
  'type': 'string',
  'enum': ['dir', 'repo']
}

set('config-file', {
  'type': 'object',
  'additionalProperties': false,
  'properties': {
    // The workdir — the box path you ran `slopbox up` against. Policy only: no `host` (it IS the box path) and no `agent` (derived: /<basename>).
    'workdir': {
      'type': 'object',
      'additionalProperties': false,
      'properties': {
        'mode': modeProperty,
        'read_only': {
          'type': 'boolean'
        }
      }
    },
    // Additional mounts. Presence of this key means you own the whole extras list.
    'mounts': {
      'type': 'array',
      'items': {
        'type': 'object',
        'additionalProperties': false,
        // `agent` is required, and must be an absolute container path — the mount's name.
        'required': ['agent'],
        'properties': {
          'host': {'type': 'string'},
          'agent': {'type': 'string', 'pattern': '^/'},
          'mode': modeProperty,
          'read_only': {'type': 'boolean'}
        }
      }
    },
    'runtime': {
      'type': 'string'
    },
    'network': {
      'type': 'object',
      'additionalProperties': false,
      'properties': {
        'subnet': {
          'type': 'string'
        },
        'egress': {
          'description': 'Whether the agent may reach the network at all. off blocks everything except the guard and guard.api_proxy hosts.',
          'type': 'string',
          'enum': ['on', 'off'],
          'default': 'on'
        }
      }
    },
    'secrets': {
      'type': 'object',
      'additionalProperties': {
        'type': 'object',
        'additionalProperties': false,
        'properties': {
          'secret_transform': {
            'description': 'How the agent-side fake is produced.',
            'type': 'string',
            'enum': ['default'],
            'default': 'default'
          },
          // Compact-shared fields (applied to whichever side does not override them).
          'type': {
            'description': 'Credential file format: yaml | yml | json | env (flat KEY=value). Explicit when the filename is ambiguous; host and agent may differ.',
            'type': 'string',
            'enum': ['yaml', 'yml', 'json', 'env']
          },
          'path': {
            'description': 'Path to the credential file (~ expanded).',
            'type': 'string'
          },
          'name': {
            'description': 'Dotted path into the credential object (e.g. refs.DEEPINFRA_API_KEY); for an env file, the bare variable name (DEEPINFRA_API_KEY).',
            'type': 'string'
          },
          'host': {
            'description': 'How the runner retrieves the REAL key (→ guard).',
            'type': 'object',
            'additionalProperties': false,
            'properties': {
              'type': {'type': 'string', 'enum': ['yaml', 'yml', 'json', 'env']},
              'path': {'type': 'string'},
              'name': {'type': 'string'}
            }
          },
          'agent': {
            'description': 'Where to write the generated fake (a slot, not a value).',
            'type': 'object',
            'additionalProperties': false,
            'properties': {
              'type': {'type': 'string', 'enum': ['yaml', 'yml', 'json', 'env']},
              'path': {'type': 'string'},
              'name': {'type': 'string'},
              'proxy_secret': {
                'description': 'A human-supplied literal fake/proxy_secret for APIs that need a specific, non-random value.',
                'type': 'string'
              }
            }
          }
        }
      }
    },
    'guard': {
      'type': 'object',
      'additionalProperties': false,
      'properties': {
        'api_proxy': {
          'type': 'object',
          'additionalProperties': {
            'type': 'object',
            'additionalProperties': false,
            'required': ['endpoint'],
            'properties': {
              'endpoint': {
                'description': 'Real upstream endpoint (hostname keys SNI interception).',
                'type': 'string'
              },
              'auth': {
                'description': 'Auth method for the credential swap.',
                'type': 'string',
                'enum': ['header'],
                'default': 'header'
              }
            }
          }
        }
      }
    }
  }
})

// Note: top-level `mode`/`mount` are removed (clean pre-release break); stale files are rejected with a specific migration error before the schema check — see runner/resolvers/config.js.