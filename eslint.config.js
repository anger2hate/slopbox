
import {defineConfig} from 'eslint/config'
import {ignore, styles, exceptions, yaml} from '#eslint/index.js'

export default defineConfig([
  ignore, styles, exceptions, yaml
])