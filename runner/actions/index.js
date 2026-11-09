// The CLI's single import surface. Each verb composes its bare action (in `actions/`) with its functional resolver wrapper (in `resolvers/`), which is the one place wired together so the resolvers stay action-free and the CLI's public surface stays put. `help` has no box, so it stays a bare action. `bin/slopbox.js` imports here, never from a resolver or bare action file.
import {up as upAction} from '#runner/actions/up.js'
import {down as downAction} from '#runner/actions/down.js'
import {status as statusAction} from '#runner/actions/status.js'
import {clear as clearAction} from '#runner/actions/clear.js'
import {list as listAction} from '#runner/actions/list.js'

import {up as resolveUp} from '#runner/resolvers/up.js'
import {down as resolveDown} from '#runner/resolvers/down.js'
import {status as resolveStatus} from '#runner/resolvers/status.js'
import {clear as resolveClear} from '#runner/resolvers/clear.js'
import {list as resolveList} from '#runner/resolvers/list.js'

export const up = resolveUp(upAction)
export const down = resolveDown(downAction)
export const status = resolveStatus(statusAction)
export const clear = resolveClear(clearAction)
export const list = resolveList(listAction)

export {showHelp} from '#runner/actions/help.js'
