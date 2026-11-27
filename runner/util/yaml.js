import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'
import {parse, stringify} from 'yaml'

export async function readYaml(path) {
  const text = await readFile(path, 'utf8')
  return parse(text)
}

export async function writeYaml(path, data) {
  // Every writer creates its artifact's parent directory (store-artifact-layout §cutover 1).
  await mkdir(dirname(path), {recursive: true, mode: 0o700})
  const text = stringify(data)
  await writeFile(path, text, 'utf8')
}
