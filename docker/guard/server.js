import express from 'express'
import {createProxyMiddleware} from 'http-proxy-middleware'
import 'dotenv/config'

const app = express()
const PORT = process.env.PORT || 3000

const PROXY_API_KEY = process.env.PROXY_API_KEY
const UPSTREAM_API_KEY = process.env.UPSTREAM_API_KEY || process.env.OPENAI_API_KEY
const UPSTREAM_TARGET = process.env.UPSTREAM_TARGET || 'https://api.openai.com'

if (!PROXY_API_KEY || !UPSTREAM_API_KEY) {
  throw new Error('Missing PROXY_API_KEY or UPSTREAM_API_KEY in environment variables.')
}

// 1. Authentication Middleware
app.use((req, res, next) => {
  const authHeader = req.headers.authorization

  // Verify the agent is using our custom proxy key
  if (!authHeader || authHeader !== `Bearer ${PROXY_API_KEY}`) {
    return res.status(401).json({
      error: {message: 'Unauthorized. Invalid Proxy API Key.'}
    })
  }

  next()
})

// 2. Proxy Middleware
const openAiProxy = createProxyMiddleware({
  target: UPSTREAM_TARGET,
  changeOrigin: true,
  on: {
    proxyReq: (proxyReq) => {
      // Swap the agent's key with the real upstream key before sending
      proxyReq.setHeader('Authorization', `Bearer ${UPSTREAM_API_KEY}`)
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

// 3. Forward all traffic upstream
app.use('/', openAiProxy)

app.listen(PORT, () => {
  console.log(`Proxy server running on port ${PORT} -> ${UPSTREAM_TARGET}`)
})
