import {execFile} from 'node:child_process'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

import {execa} from 'execa'
import {stringify} from 'yaml'

import {sealSecrets} from '#runner/lib/secrets.js'

const execFileAsync = promisify(execFile)
const fixtureDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const project = `slopbox-net-it-${process.pid}-${Date.now()}`
const work = await mkdtemp(join(tmpdir(), 'slopbox-network-integration-'))
const composeFile = join(work, 'compose.yaml')
const subnet = process.env.TEST_SANDBOX_SUBNET || '10.254.254.0/29'
const guardIp = process.env.TEST_GUARD_IP || '10.254.254.2'
const agentIp = process.env.TEST_AGENT_IP || '10.254.254.3'
const secretsKeyFile = join(work, 'secrets', 'secrets.key')
const sealed = sealSecrets(JSON.stringify({
  credentials: {refs: {}},
  api_proxy: [{
    name: 'api',
    endpoint: 'https://api.test',
    hostname: 'api.test',
    auth: 'header',
    key: 'real-api-token-0987654321',
    fake: 'fake-network-token-1234567890'
  }]
}))
const allowlist = [
  {host: 'plain.test', ports: [8000]},
  {host: 'web.test', ports: [80]},
  {host: 'secure.test', ports: [443]},
  {host: 'api.test', ports: [443]},
  {host: 'blocked.test', ports: [80, 443, 8000]},
  {host: 'registry.npmjs.org', ports: [443]},
  {host: 'registry-1.docker.io', ports: [443]},
  {host: 'auth.docker.io', ports: [443]},
  {host: 'production.cloudflare.docker.com', ports: [443]}
]

function compose(args, options = {}) {
  return execa('docker', ['compose', '-p', project, '-f', composeFile, ...args], {
    cwd: repoRoot,
    ...options
  })
}

async function retry(label, operation, attempts = 90) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation()
    } catch (err) {
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
  throw new Error(`${label} did not become ready: ${lastError?.message}`)
}

async function certificates() {
  await mkdir(join(work, 'box-ca'), {recursive: true})
  await mkdir(join(work, 'upstream'), {recursive: true})
  await mkdir(join(work, 'logs'), {recursive: true})
  await mkdir(dirname(secretsKeyFile), {recursive: true})

  await execFileAsync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=slopbox integration box CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', join(work, 'box-ca', 'ca.key'),
    '-out', join(work, 'box-ca', 'ca.crt')
  ])
  await execFileAsync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=slopbox integration upstream CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', join(work, 'upstream', 'ca.key'),
    '-out', join(work, 'upstream', 'ca.crt')
  ])
  await execFileAsync('openssl', [
    'req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=web.test',
    '-keyout', join(work, 'upstream', 'tls.key'),
    '-out', join(work, 'upstream', 'tls.csr')
  ])
  const extensions = join(work, 'upstream', 'tls.ext')
  await writeFile(extensions, [
    'basicConstraints=critical,CA:FALSE',
    'extendedKeyUsage=serverAuth',
    'subjectAltName=DNS:web.test,DNS:secure.test,DNS:api.test,DNS:other.test,DNS:sub.web.test',
    ''
  ].join('\n'))
  await execFileAsync('openssl', [
    'x509', '-req', '-days', '1', '-sha256',
    '-in', join(work, 'upstream', 'tls.csr'),
    '-CA', join(work, 'upstream', 'ca.crt'),
    '-CAkey', join(work, 'upstream', 'ca.key'),
    '-CAcreateserial',
    '-extfile', extensions,
    '-out', join(work, 'upstream', 'tls.crt')
  ])
}

async function writeCompose(egress = 'off') {
  const config = {
    networks: {
      sandbox: {internal: true, ipam: {config: [{subnet}]}},
      egress: {driver: 'bridge'}
    },
    services: {
      upstream: {
        image: 'node:22.23.4-slim',
        command: ['node', '/run/test/upstream.cjs'],
        networks: {
          egress: {
            aliases: ['plain.test', 'web.test', 'secure.test', 'api.test', 'other.test', 'sub.web.test']
          }
        },
        volumes: [
          `${join(work, 'upstream')}:/run/upstream:ro`,
          `${join(fixtureDir, 'upstream.cjs')}:/run/test/upstream.cjs:ro`
        ]
      },
      guard: {
        build: {context: join(repoRoot, 'docker', 'guard'), network: 'host'},
        depends_on: ['upstream'],
        cap_add: ['NET_ADMIN'],
        sysctls: ['net.ipv4.ip_forward=1'],
        networks: {sandbox: {ipv4_address: guardIp}, egress: {}},
        environment: {
          SECRETS_ENCRYPTED: sealed.blob,
          SECRETS_KEY_FILE: '/usr/local/guard/secrets/secrets.key',
          CA_DIR: '/usr/local/guard/ca',
          GUARD_LOG_DIR: '/usr/local/guard/logs',
          GUARD_IP: guardIp,
          SLOPBOX_EGRESS: egress,
          SLOPBOX_ALLOWLIST: JSON.stringify(allowlist),
          NODE_EXTRA_CA_CERTS: '/run/upstream/ca.crt'
        },
        extra_hosts: ['blocked.test:169.254.169.254'],
        volumes: [
          `${join(work, 'secrets')}:/usr/local/guard/secrets`,
          `${join(work, 'box-ca')}:/usr/local/guard/ca:ro`,
          `${join(work, 'logs')}:/usr/local/guard/logs`,
          `${join(work, 'upstream', 'ca.crt')}:/run/upstream/ca.crt:ro`
        ]
      },
      agent: {
        build: {context: fixtureDir, dockerfile: 'agent.Dockerfile', network: 'host'},
        privileged: true,
        depends_on: ['guard'],
        cap_add: ['NET_ADMIN'],
        dns: [guardIp],
        networks: {sandbox: {ipv4_address: agentIp}},
        environment: {
          SLOPBOX_GUARD_IP: guardIp,
          TEST_DIND: 'true',
          NODE_EXTRA_CA_CERTS: '/run/slopbox/ca.crt'
        },
        entrypoint: ['/bin/sh', '/run/test/agent-entrypoint.sh'],
        extra_hosts: ['blocked.test:169.254.169.254'],
        volumes: [
          `${join(work, 'box-ca', 'ca.crt')}:/run/slopbox/ca.crt:ro`,
          `${fixtureDir}:/run/test:ro`
        ]
      }
    }
  }
  await writeFile(composeFile, stringify(config))
}

async function resetSecretsKey() {
  await writeFile(secretsKeyFile, `${sealed.key}\n`, {mode: 0o600})
}

async function addAgentHosts() {
  const {stdout: id} = await compose(['ps', '-q', 'upstream'])
  const {stdout: ip} = await execa('docker', [
    'inspect', '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', id.trim()
  ])
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`invalid upstream IP: ${ip}`)
  await compose(['exec', '-T', 'agent', 'sh', '-c',
    `printf '%s\n' '${ip} other.test sub.web.test' >> /etc/hosts`
  ])
}

async function assertFirewallOrder() {
  const {stdout} = await compose(['exec', '-T', 'guard', 'iptables', '-S', 'FORWARD'])
  const rules = stdout.trim().split('\n')
  const first = (fragment) => rules.findIndex((line) => line.includes(fragment))
  const customAccept = first('--dport 8000 -j ACCEPT')
  assertIndex(customAccept, 'custom-port ACCEPT', stdout)
  const returnRule = first('ESTABLISHED,RELATED')
  const terminal = rules.findIndex((line) => /-i \S+ -j REJECT$/.test(line) && !line.includes(' -d '))
  assertIndex(first('--dport 53 -j DROP'), 'DNS DROP', stdout)
  assertIndex(first('-d 169.254.0.0/16'), 'destination blocklist', stdout)
  assertIndex(returnRule, 'return-path ACCEPT', stdout)
  assertIndex(terminal, 'terminal REJECT', stdout)
  if (!(first('-d 169.254.0.0/16') < customAccept &&
        first('--dport 53 -j DROP') < customAccept &&
        customAccept < returnRule && returnRule < terminal)) {
    throw new Error(`incorrect FORWARD rule order:\n${stdout}`)
  }
}

function assertIndex(index, label, output) {
  if (index < 0) throw new Error(`missing ${label}:\n${output}`)
}

async function verifyRunnerStartupFailures() {
  const cases = [
    ['missing ports', 'host: example.com'],
    ['empty ports', 'host: example.com\n      ports: []'],
    ['forbidden DNS port', 'host: example.com\n      ports: [53]'],
    ['CIDR host', 'host: 10.0.0.0/8\n      ports: [8000]'],
    ['IPv6 host', 'host: "::1"\n      ports: [8000]']
  ]
  for (const [label, entry] of cases) {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-invalid-network-'))
    try {
      await writeFile(join(dir, 'slopbox.yaml'), `network:\n  egress: off\n  allowlist:\n    - ${entry}\n`)
      const result = await execa(process.execPath, [
        join(repoRoot, 'bin', 'slopbox.js'), '--silent', 'status', '--path', dir
      ], {cwd: repoRoot, env: {...process.env, SLOPBOX_STORE: work}, reject: false})
      if (result.exitCode === 0) throw new Error(`${label} unexpectedly passed startup validation`)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  }
}

async function verifyUnresolvableStartup() {
  const index = allowlist.findIndex((entry) => entry.host === 'plain.test')
  allowlist.splice(index, 1, {host: 'missing.invalid', ports: [443]})
  await writeCompose('off')
  await compose(['up', '-d', '--force-recreate', '--no-deps', 'guard'])
  await retry('unresolvable-host startup failure', async () => {
    const {stdout} = await compose(['logs', '--no-color', 'guard'])
    if (!stdout.includes('no IPv4 answer')) throw new Error('failure has not surfaced yet')
  }, 30)
  const {stdout: id} = await compose(['ps', '-aq', 'guard'])
  const {stdout: running} = await execa('docker', [
    'inspect', '--format', '{{.State.Running}}', id.trim()
  ])
  if (running.trim() !== 'false') throw new Error('guard stayed running after unresolvable allowlist host')
}

async function externalFlows() {
  await retry('Docker-in-Docker daemon', async () => {
    await compose(['exec', '-T', 'agent', 'docker', 'info', '--format', '{{.ServerVersion}}'])
  })
  await compose(['exec', '-T', 'agent', 'sh', '-c',
    'mkdir -p /tmp/npm-flow && cd /tmp/npm-flow && npm pack left-pad@1.3.0'
  ], {stdio: 'inherit'})
  await compose(['exec', '-T', 'agent', 'docker', 'pull', 'alpine:3.20'], {stdio: 'inherit'})
  await compose(['exec', '-T', 'agent', 'docker', 'image', 'inspect', 'alpine:3.20'])
  await dindDnsChecks()
}

/* DinD inner-container DNS coverage: the production `dockerd --dns "$SLOPBOX_GUARD_IP"` behavior
   must route inner-container lookups through the guard, so allowlisted names resolve and
   unlisted names are refused under `egress: off`, across the default bridge, embedded DNS on a
   user-defined network, and a Dockerfile RUN instruction. */
async function dindDnsChecks() {
  const resolve = (name, extra = []) => compose(
    ['exec', '-T', 'agent', 'docker', 'run', '--rm', ...extra, 'alpine:3.20', 'getent', 'hosts', name],
    {reject: false}
  )

  // Default bridge: the daemon's --dns points inner containers at the guard directly.
  const allowed = await resolve('web.test')
  if (allowed.exitCode !== 0 || !/^\d+(\.\d+){3}/m.test(allowed.stdout)) {
    throw new Error(`allowlisted name did not resolve on the default bridge:\n${allowed.stdout}${allowed.stderr}`)
  }
  const refused = await resolve('unlisted.invalid')
  if (refused.exitCode === 0) {
    throw new Error('unlisted name unexpectedly resolved on the default bridge')
  }

  // User-defined network: Docker's embedded DNS (127.0.0.11) forwards to the guard.
  const network = 'slopbox-dns-check'
  await compose(['exec', '-T', 'agent', 'docker', 'network', 'create', network])
  try {
    const allowedNet = await resolve('web.test', ['--network', network])
    if (allowedNet.exitCode !== 0 || !/^\d+(\.\d+){3}/m.test(allowedNet.stdout)) {
      throw new Error(`allowlisted name did not resolve on a user-defined network:\n${allowedNet.stdout}${allowedNet.stderr}`)
    }
    const refusedNet = await resolve('unlisted.invalid', ['--network', network])
    if (refusedNet.exitCode === 0) {
      throw new Error('unlisted name unexpectedly resolved on a user-defined network')
    }
  } finally {
    await compose(['exec', '-T', 'agent', 'docker', 'network', 'rm', network], {reject: false})
  }

  // Dockerfile RUN: the build phase inherits the daemon --dns and must resolve allowlisted names.
  const dockerfile = 'FROM alpine:3.20\nRUN getent hosts web.test\n'
  const built = await compose(['exec', '-T', 'agent', 'sh', '-c',
    'mkdir -p /tmp/dind-dns-build && ' +
    `printf '%s' '${dockerfile}' > /tmp/dind-dns-build/Dockerfile && ` +
    'docker build -q /tmp/dind-dns-build'
  ], {reject: false})
  if (built.exitCode !== 0) {
    throw new Error(`Dockerfile RUN could not resolve the allowlisted name:\n${built.stdout}${built.stderr}`)
  }
}

async function main() {
  await execa('docker', ['info', '--format', '{{.ServerVersion}}'], {cwd: repoRoot})
  await verifyRunnerStartupFailures()
  await certificates()
  await resetSecretsKey()
  await writeCompose('off')
  await compose(['up', '-d', '--build'], {stdio: 'inherit'})
  await addAgentHosts()
  await retry('guard listeners', async () => {
    const {stdout} = await compose(['logs', '--no-color', 'guard'])
    if (!stdout.includes('"event":"tls-listen"')) throw new Error('listeners not logged yet')
  })
  await compose(['exec', '-T', 'agent', 'node', '/run/test/agent-checks.cjs'], {stdio: 'inherit'})
  await assertFirewallOrder()
  if (process.env.NETWORK_INTEGRATION_EXTERNAL !== '0') await externalFlows()

  await resetSecretsKey()
  await writeCompose('on')
  await compose(['up', '-d', '--force-recreate', '--no-deps', 'guard'], {stdio: 'inherit'})
  await retry('egress-on guard', async () => {
    const {stdout} = await compose(['logs', '--no-color', 'guard'])
    if (!stdout.includes('"event":"tls-listen"')) throw new Error('listeners not logged yet')
  })
  await compose(['exec', '-T', '-e', 'MODE=on', 'agent', 'node', '/run/test/agent-checks.cjs'], {
    stdio: 'inherit'
  })
  await verifyUnresolvableStartup()

  // Policy logs name destinations only; sealed test credential values must never appear there.
  const logs = await readFile(join(work, 'logs', 'tls.log'), 'utf8')
  if (logs.includes(sealed.key) || logs.includes('real-api-token-0987654321')) {
    throw new Error('guard policy logs exposed sealed credentials')
  }
  process.stdout.write('network allowlist integration checks passed\n')
}

try {
  await main()
} catch (err) {
  process.stderr.write(`${err.stack}\n`)
  try {
    const {stdout} = await compose(['logs', '--no-color', '--tail', '200'])
    process.stderr.write(`${stdout}\n`)
  } catch {
    // Preserve the original failure when even diagnostic log collection is unavailable.
  }
  process.exitCode = 1
} finally {
  if (process.env.KEEP_NETWORK_INTEGRATION !== '1') {
    await compose(['down', '-v', '--remove-orphans'], {reject: false})
    await rm(work, {recursive: true, force: true})
  } else {
    process.stderr.write(`integration artifacts retained: ${work} (project ${project})\n`)
  }
}
