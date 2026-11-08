// The CLI's single import surface: each verb is re-exported under its public name from its resolver (which wraps the bare action). `help` has no box, so it stays a bare action. `bin/slopbox.js` imports here, never from a resolver file.
export {up} from '#runner/resolvers/up.js'
export {down} from '#runner/resolvers/down.js'
export {status} from '#runner/resolvers/status.js'
export {clear} from '#runner/resolvers/clear.js'
export {list} from '#runner/resolvers/list.js'
export {showHelp} from '#runner/actions/help.js'
