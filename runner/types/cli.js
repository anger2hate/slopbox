
import types from './lib/index.js'

const {set} = types.use('cli')

set('schwab', {
  enum: ['auth-url', 'tokens', 'refresh', 'auth']
})