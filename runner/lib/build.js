import {randomBytes} from 'node:crypto'
import {readYaml, writeYaml} from '#runner/util/yaml.js'

export const PROXY_BASE_URL = 'http://localhost:8080'

// Generates a URL-safe, base64-encoded random token.
export function generateProxyToken() {
  return randomBytes(24).toString('base64url')
}

// Recursively rewrites every key named `baseUrl` to the proxy URL.
function rewriteBaseUrls(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      rewriteBaseUrls(item)
    }
    return
  }

  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key.toLowerCase() === 'baseurl') {
        value[key] = PROXY_BASE_URL
      } else {
        rewriteBaseUrls(child)
      }
    }
  }
}

// Reads a `.credentials.yml`, replaces `refs` with a single `proxy_token`, writes to `outputPath`.
export async function swapCredentialsForProxy(inputPath, outputPath) {
  const data = await readYaml(inputPath)
  const token = generateProxyToken()

  data.refs = {proxy_token: token}

  await writeYaml(outputPath, data)
  return token
}

// Reads YAML, swaps every `baseUrl` for the proxy URL, writes to `outputPath`.
export async function swapBaseUrlsForProxy(inputPath, outputPath) {
  const data = await readYaml(inputPath)

  rewriteBaseUrls(data)

  await writeYaml(outputPath, data)
  return PROXY_BASE_URL
}
