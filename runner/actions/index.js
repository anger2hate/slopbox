// The CLI's single import surface: a flat re-export of the self-contained commander handlers. Each action imports its resolver from `resolvers/`, resolves the box facts, then runs its own code. `help` has no box, so it stays a bare action. `bin/slopbox.js` imports here.
export {up} from '#runner/actions/up.js'
export {down} from '#runner/actions/down.js'
export {status} from '#runner/actions/status.js'
export {clear} from '#runner/actions/clear.js'
export {list} from '#runner/actions/list.js'
export {showHelp} from '#runner/actions/help.js'
