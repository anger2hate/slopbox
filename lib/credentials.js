import {randomBytes} from 'node:crypto'
import {readYaml, writeYaml} from './yaml.js'

// Generates a URL-safe, base64-encoded random token.
export function generateProxyToken() {
  return randomBytes(24).toString('base64url')
}

// Reads a `.credentials.yml` file, replaces the entire `refs` map with a
// single `proxy_token` entry, and writes the result to `outputPath`.
//
// Returns the generated token.
export async function swapCredentialsForProxy(inputPath, outputPath) {
  const data = await readYaml(inputPath)
  const token = generateProxyToken()

  data.refs = {proxy_token: token}

  await writeYaml(outputPath, data)
  return token
}
