import * as report from '#runner/actions/reports/status.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function status({path = '.'} = {}) {
  const box = await resolveBox({path})
  report.status(box)
}
