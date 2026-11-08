import {ps, inspect, stats} from '#runner/wrappers/docker.js'
import {parseMemUsageBytes} from '#runner/util/format.js'

// Per-box DISK (writable layers + distinct image sizes) and MEMORY; best-effort, resolving to 0 on failure.
export async function projectDiskAndMemory(project, {env = process.env} = {}) {
  const empty = {diskBytes: 0, memoryBytes: 0}
  try {
    const idsOut = await ps({filter: `label=com.docker.compose.project=${project}`, all: true, quiet: true, env})
    const ids = idsOut.split('\n').map((line) => line.trim()).filter(Boolean)
    if (ids.length === 0) return empty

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

    return {diskBytes, memoryBytes}
  } catch {
    return empty
  }
}
