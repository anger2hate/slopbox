import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

import express from 'express'
import {createProxyMiddleware} from 'http-proxy-middleware'
import 'dotenv/config'
import './dns-server.js'
import './ui-relay.js'
import './tls-interceptor.js'

const app = express()
const PORT = process.env.PORT || 3000

const PROXY_API_KEY = process.env.PROXY_API_KEY
const DSH_CREDENTIALS = process.env.DSH_CREDENTIALS

if (!PROXY_API_KEY) {
  throw new Error('Missing PROXY_API_KEY in environment variables.')
}
if (!DSH_CREDENTIALS) {
  throw new Error('Missing DSH_CREDENTIALS in environment variables.')
}

/* The real upstream credentials, passed to the guard as a base64url JSON string by the runner.
   This is the guard's only source of real keys; it is never written to disk. */
const credentials = JSON.parse(Buffer.from(DSH_CREDENTIALS, 'base64url').toString('utf8'))
const refs = credentials?.refs ?? {}

/* The per-box routing table, mounted read-only into the guard (never baked into the image).
   Maps each provider name to its real upstream baseURL and the apiKeyEnv ref holding its key. */
const providersFile = fileURLToPath(new URL('./providers.json', import.meta.url))
const providers = JSON.parse(readFileSync(providersFile, 'utf8')).providers ?? {}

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

// 2. Route resolution — pick the upstream target and the real key from providers.json + DSH_CREDENTIALS.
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
