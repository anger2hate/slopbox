import {readdir, stat} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

import {ps, inspect, stats} from '#runner/wrappers/docker.js'
import {parseMemUsageBytes} from '#runner/util/format.js'

// The compose project prefix a store dir name is derived from (see resolvers/host.js).
const PROJECT_PREFIX = 'slopbox_'

// Host-level store root (~/.slopbox or SLOPBOX_STORE); mirrors resolvers/host.js storeRoot.
function storeRoot() {
  return process.env.SLOPBOX_STORE || join(homedir(), '.slopbox')
}

// On-disk size of the box's store dir (~/.slopbox/projects/<name>/) in bytes; 0 if absent.
async function storeDiskBytes(project) {
  const dirName = project.slice(PROJECT_PREFIX.length)
  const dir = join(storeRoot(), 'projects', dirName)
  try {
    return await dirSize(dir)
  } catch {
    return 0
  }
}

// Recursive byte count; symlinks are skipped so the store's symlink view never double-counts.
async function dirSize(dir) {
  let total = 0
  const entries = await readdir(dir, {withFileTypes: true})
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) total += await dirSize(path)
    else if (entry.isFile()) total += (await stat(path)).size
  }
  return total
}

// Sum per-box disk (layers + image + store) and memory; best-effort, 0 on failure.
export async function projectDiskAndMemory(project, {env = process.env} = {}) {
  const empty = {diskBytes: 0, memoryBytes: 0}
  try {
    const idsOut = await ps({filter: `label=com.docker.compose.project=${project}`, all: true, quiet: true, env})
    const ids = idsOut.split('\n').map((line) => line.trim()).filter(Boolean)

    // The store exists even for stopped boxes, so it is counted apart from docker probes.
    const storeBytes = await storeDiskBytes(project)
    if (ids.length === 0) return {diskBytes: storeBytes, memoryBytes: 0}

    const containers = JSON.parse(await inspect({ids, env}))
    const imageIds = new Set()
    let diskBytes = 0
    const runningIds = []
    for (const container of containers) {
      diskBytes += container.SizeRw ?? 0
      if (container.Image) imageIds.add(container.Image)
      if (container.State?.Running) runningIds.push(container.Id)
    }

    if (imageIds.size > 0) {
      const images = JSON.parse(await inspect({ids: [...imageIds], env}))
      diskBytes += images.reduce((sum, image) => sum + (image.Size ?? 0), 0)
    }

    let memoryBytes = 0
    if (runningIds.length > 0) {
      const statsOut = await stats({ids: runningIds, env})
      for (const line of statsOut.split('\n')) {
        const text = line.trim()
        if (!text) continue
        try {
          memoryBytes += parseMemUsageBytes(JSON.parse(text).MemUsage)
        } catch {
          // A malformed stats line should not fail the whole listing.
        }
      }
    }

    return {diskBytes: diskBytes + storeBytes, memoryBytes}
  } catch {
    return empty
  }
}
