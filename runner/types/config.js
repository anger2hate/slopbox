
import types from './lib/index.js'

const {set} = types.use('config')

set('config-file', {
  'type': 'object',
  'additionalProperties': false,
  'properties': {
    'mode': {
      'enum': ['dir', 'repo']
    },
    'runtime': {
      'type': 'string'
    },
    'mount': {
      'type': 'object',
      'additionalProperties': false,
      'properties': {
        'read_only': {
          'type': 'boolean',
          'default': false
        },
        'ignore': {
          'description': 'Paths the agent cannot read.',
          'type': 'array',
          'items': {'type': 'string'},
          'default': []
        }
      }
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
              },
              'credentials': {
                'type': 'object',
                'additionalProperties': false,
                'required': ['path', 'name'],
                'properties': {
                  'type': {
                    'description': 'Credential file format; explicit when the filename is ambiguous.',
                    'type': 'string',
                    'enum': ['yaml', 'yml', 'json']
                  },
                  'path': {
                    'description': 'Path to the credential file (~ expanded).',
                    'type': 'string'
                  },
                  'name': {
                    'description': 'Dotted path into the credential object (e.g. refs.DEEPINFRA_API_KEY).',
                    'type': 'string'
                  }
                }
              },
              'proxy_secret': {
                'description': 'The literal the agent sends in place of the real key.',
                'type': 'string'
              }
            }
          }
        }
      }
    }
  }
})