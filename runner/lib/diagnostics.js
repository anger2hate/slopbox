import {mkdir, writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'

// Write the redacted resolved-box snapshot without exposing the artifact mechanics to up.
export async function writeResolvedBox(box) {
  const path = box.host.resolved_box_path
  await mkdir(dirname(path), {recursive: true})
  await writeFile(path, JSON.stringify(redactBox(box), null, 2))
}

function redactBox(box) {
  const copy = JSON.parse(JSON.stringify(box))
  for (const entry of copy.api_proxy ?? []) {
    if (typeof entry.key === 'string') entry.key = '<REDACTED>'
    if (typeof entry.fake === 'string') entry.fake = '<REDACTED>'
  }
  return copy
}
