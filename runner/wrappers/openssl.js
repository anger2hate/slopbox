import {execa} from 'execa'

import {redact, log} from '#runner/util/renderer.js'
import {createBoundedBuffer, createLineBuffer} from '#runner/util/subprocess.js'

/* Thin transport over the `openssl` CLI via Execa (spec §3.1). Functions map 1:1 to an
   openssl invocation; nothing slopbox-specific lives here. */

const TAIL_MAX = 4000

async function runOpenssl(args) {
  const stderrTail = createBoundedBuffer(TAIL_MAX)
  const lines = createLineBuffer((line) => log.child('openssl', line))

  const subprocess = execa('openssl', args, {
    stdout: 'pipe',
    stderr: 'pipe',
    buffer: false,
    reject: false,
    stripFinalNewline: false
  })
  subprocess.stderr.on('data', (chunk) => {
    stderrTail.write(chunk)
    lines.write(chunk)
  })

  const result = await subprocess
  lines.end()

  if (result.failed) {
    const detail = redact(String(stderrTail.value).trim())
    throw new Error(detail ? `openssl ${args.join(' ')} failed: ${detail}` : `openssl ${args.join(' ')} failed`)
  }
}

// Generates a self-signed x509 CA key + cert at `keyOut` and `certOut` (long-lived internal CA).
export function genCa({keyOut, certOut, days, subject}) {
  return runOpenssl([
    'req', '-x509',
    '-newkey', 'rsa:2048',
    '-nodes',
    '-keyout', keyOut,
    '-out', certOut,
    '-days', String(days),
    '-subj', subject,
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign'
  ])
}
