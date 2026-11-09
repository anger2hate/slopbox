// Builds a commander-compatible verb handler from a bare action. The action arrives in the signature (never imported), so a resolver stays a pure functional wrapper with no dependency on the action layer. `resolve` receives the injected action plus commander's args verbatim (positional args then the options object) and returns the handler's result.
export function wrap(resolve) {
  return (action) => (...args) => resolve(action, ...args)
}
