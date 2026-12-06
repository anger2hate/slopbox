import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/down.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {startSpinner, stopSpinner, updateSpinnerText, redact, style} from '#runner/util/renderer.js'

// Tear down a materialized box's agent stack; exits cleanly when nothing is running.
export async function down({path = '.'} = {}) {
  const startedAt = performance.now()
  const box = await resolveBox({path})
  const opts = {files: [box.host.compose_path, box.host.compose_volumes_path], project: box.host.project}

  if (!box.runtime.running) {
    report.notRunning(box)
    return
  }

  report.takingDown(box)
  startSpinner('taking down agent')
  try {
    await docker.down({...opts, onOutput: (line) => updateSpinnerText(`${style.dimBold('docker')}: ${redact(line)}`)})
  } finally {
    stopSpinner()
  }
  report.down(performance.now() - startedAt)
}
