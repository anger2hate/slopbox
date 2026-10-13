import {readYaml, writeYaml} from './yaml.js'

export const PROXY_BASE_URL = 'http://localhost:8080'

// Recursively walks the parsed YAML and rewrites every key named `baseUrl`
// (case-insensitive) to the proxy URL. Works whether `baseUrl` appears at the
// top level, under `refs`, or nested arbitrarily deep.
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

// Reads a YAML file, swaps every `baseUrl` for the proxy URL, and writes the
// result to `outputPath`.
export async function swapBaseUrlsForProxy(inputPath, outputPath) {
  const data = await readYaml(inputPath)

  rewriteBaseUrls(data)

  await writeYaml(outputPath, data)
  return PROXY_BASE_URL
}
