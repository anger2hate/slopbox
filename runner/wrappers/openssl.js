import {execFile} from 'node:child_process'

/* Thin transport over the `openssl` CLI. Functions map 1:1 to an openssl invocation;
   nothing slopbox-specific lives here. */

function execFileP(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err, _stdout, stderr) => {
      if (err) reject(new Error(`${file} ${args.join(' ')} failed: ${String(stderr).trim() || err.message}`))
      else resolve()
    })
  })
}

// Generates a self-signed x509 CA key + cert at `keyOut` and `certOut` (long-lived internal CA).
export function genCa({keyOut, certOut, days, subject}) {
  return execFileP('openssl', [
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
