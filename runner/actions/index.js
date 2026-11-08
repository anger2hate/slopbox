// The CLI's single import surface: each verb is re-exported under its public name. Split verbs expose their resolver (which wraps the bare action); not-yet-split verbs re-export the bare action. `bin/slopbox.js` imports here, never from a resolver file.
export {up} from '#runner/resolvers/up.js'
export {down} from '#runner/actions/down.js'
export {status} from '#runner/actions/status.js'
export {clear} from '#runner/actions/clear.js'
export {list} from '#runner/actions/list.js'
export {showHelp} from '#runner/actions/help.js'
