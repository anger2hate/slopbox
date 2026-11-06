import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

import express from 'express'
import {createProxyMiddleware} from 'http-proxy-middleware'
import 'dotenv/config'
import './dns-server.js'
import './ui-relay.js'
import {decryptSecrets} from './secrets.js'
import {startInterceptor} from './tls-interceptor.js'

const app = express()
const PORT = process.env.PORT || 3000

const PROXY_API_KEY = process.env.PROXY_API_KEY

if (!PROXY_API_KEY) {
  throw new Error('Missing PROXY_API_KEY in environment variables.')
}

/* The decrypted secret payload {credentials, ca}: the real upstream credentials plus the
   box's internal CA (key + cert) for minting per-SNI leaf certs. Decrypted on startup from
   SECRETS_ENCRYPTED + the mounted key file (deleted on use); held in memory only. */
const secrets = decryptSecrets()
const credentials = secrets.credentials ?? {refs: {}}
const refs = credentials.refs ?? {}
const ca = secrets.ca ?? null

/* The per-box routing table, mounted read-only into the guard (never baked into the image).
   Maps each provider name to its real upstream baseURL and the apiKeyEnv ref holding its key.
   Tolerates absence so the guard still boots (and the broker simply 404s unknown providers). */
const providersFile = fileURLToPath(new URL('./providers.json', import.meta.url))
let providers = {}
try {
  providers = JSON.parse(readFileSync(providersFile, 'utf8')).providers ?? {}
} catch {
  providers = {}
}

/* Parses a guard route like "/api/providers/deepinfra/chat/completions" into the upstream
   target (origin) and the rewritten path (provider baseURL path + remaining route).
   Returns null when the provider is unknown or the path is not a provider route. */
function routeRequest(url) {
  const match = String(url).match(/^\/api\/providers\/([^/]+)(\/.*)?$/)
  if (!match) return null

  const name = match[1]
  const provider = providers[name]
  if (!provider) return null

  const rest = match[2] || ''
  let target = provider.baseURL
  let basePath = ''
  try {
    const parsed = new URL(provider.baseURL)
    target = parsed.origin
    basePath = parsed.pathname.replace(/\/+$/, '')
  } catch {
    // baseURL missing a scheme — treat it as the target verbatim.
  }

  return {
    name,
    provider,
    target,
    upstreamPath: basePath + rest
  }
}

// 1. Authentication Middleware — the shared proxy key check for every request.
app.use((req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader || authHeader !== `Bearer ${PROXY_API_KEY}`) {
    return res.status(401).json({
      error: {message: 'Unauthorized. Invalid Proxy API Key.'}
    })
  }

  next()
})

// 2. Route resolution — pick the upstream target and the real key from providers.json + the decrypted secrets.
app.use((req, res, next) => {
  const route = routeRequest(req.url)
  if (!route) {
    return res.status(404).json({error: {message: 'Unknown provider.'}})
  }

  const realKey = refs[route.provider.apiKeyEnv]
  if (typeof realKey !== 'string' || realKey.length === 0) {
    return res.status(500).json({
      error: {message: `No upstream key for provider "${route.name}".`}
    })
  }

  req.slopboxTarget = route.target
  req.slopboxPath = route.upstreamPath
  req.slopboxApiKey = realKey
  next()
})

// 3. Proxy Middleware — forwards to the resolved provider, swapping in its real key.
const providersProxy = createProxyMiddleware({
  changeOrigin: true,
  router: (req) => req.slopboxTarget,
  pathRewrite: (path, req) => req.slopboxPath,
  on: {
    proxyReq: (proxyReq, req) => {
      proxyReq.setHeader('Authorization', `Bearer ${req.slopboxApiKey}`)
    },
    proxyRes: (proxyRes, req) => {
      console.log(`${req.method} ${req.url} -> ${proxyRes.statusCode}`)
    },
    error: (err, req, res) => {
      console.error(`${req.method} ${req.url} proxy error: ${err.message}`)
      if (!res.headersSent) {
        res.status(502).json({error: {message: 'Bad gateway.'}})
      }
    }
  }
})

app.use('/', providersProxy)

app.listen(PORT, () => {
  console.log(`Proxy server running on port ${PORT} with ${Object.keys(providers).length} provider(s)`)
})

// Transparent 80/443 interception with allowlisted credential swap (see docs/tls-interceptor.md).
startInterceptor({providers, secrets: credentials, ca})
