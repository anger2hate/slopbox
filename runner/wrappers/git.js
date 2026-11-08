import {spawn} from 'node:child_process'

import {out} from '#runner/util/logger.js'

// Clones `src` into `dest` (a plain `git clone`); resolves on clean exit and reports the clone to the logger.
export function clone(src, dest) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['clone', src, dest])
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        out(`cloned agent repo to ${dest}`)
        resolve()
      } else {
        reject(new Error(`git clone ${src} ${dest} exited with code ${code}${stderr ? `:\n${stderr.trim()}` : ''}`))
      }
    })
  })
}
