#!/usr/bin/env node

import {run} from '#lib/index.js'

run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
