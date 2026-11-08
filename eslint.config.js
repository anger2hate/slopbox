
import {defineConfig} from 'eslint/config'
import {ignore, styles, exceptions, boundaries, yaml} from '#eslint/index.js'

export default defineConfig([
  ignore, styles, exceptions, boundaries, yaml
])