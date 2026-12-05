import types from './lib/index.js'

const {set} = types.use('config')

// Define the workdir/mount mode enum: dir = declared plain dir, repo = carries a .git.
const modeProperty = {
  'type': 'string',
  'enum': ['dir', 'repo']
}

set('config-file', {
  'type': 'object',
  'additionalProperties': false,
  'properties': {
    // Agent-container capabilities. `dind` opts the agent back into the Docker-in-Docker
    // behavior removed by default: it installs the docker daemon into the image, runs
    // dockerd at boot, and marks the agent container privileged (the secure default is off).
    'agent': {
      'type': 'object',
      'additionalProperties': false,
      'properties': {
        'dind': {
          'type': 'boolean',
          'default': false
        }
      }
    },
    // The workdir (the box path): no host (it IS the path), no agent (derived /<basename>).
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
          'description': 'Whether the agent may reach the network at all. off blocks everything except the guard and api_proxy hosts.',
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
              'fake': {
                'description': 'A human-supplied literal fake for APIs that need a specific, non-random value.',
                'type': 'string',
                'minLength': 16
              }
            }
          }
        }
      }
    },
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
})

// Note: top-level mode/mount are removed; stale files get a migration error (resolvers/config.js).