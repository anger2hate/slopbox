import {readFile, writeFile} from 'node:fs/promises'
import {parse, stringify} from 'yaml'

export async function readYaml(path) {
  const text = await readFile(path, 'utf8')
  return parse(text)
}

export async function writeYaml(path, data) {
  const text = stringify(data)
  await writeFile(path, text, 'utf8')
}
