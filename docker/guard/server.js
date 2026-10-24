const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const PROXY_API_KEY = process.env.PROXY_API_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

if (!PROXY_API_KEY || !OPENAI_API_KEY) {
  console.error("Missing PROXY_API_KEY or OPENAI_API_KEY in environment variables.");
  process.exit(1);
}

// 1. Authentication Middleware
app.use((req, res, next) => {
  const authHeader = req.headers.authorization;
  
  // Verify the agent is using our custom proxy key
  if (!authHeader || authHeader !== `Bearer ${PROXY_API_KEY}`) {
    return res.status(401).json({ 
      error: { message: "Unauthorized. Invalid Proxy API Key." } 
    });
  }
  
  next();
});

// 2. Proxy Middleware
const openAiProxy = createProxyMiddleware({
  target: 'https://api.openai.com',
  changeOrigin: true,
  on: {
    proxyReq: (proxyReq, req, res) => {
      // Swap the agent's key with the real OpenAI key before sending
      proxyReq.setHeader('Authorization', `Bearer ${OPENAI_API_KEY}`);
    }
  }
});

// 3. Forward all traffic to OpenAI
app.use('/', openAiProxy);

app.listen(PORT, () => {
  console.log(`OpenAI Proxy server running on port ${PORT}`);
});