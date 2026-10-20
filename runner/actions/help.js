// `slopbox help [command]` — git-like help.
//
//   help            → general usage (same as `slopbox --help`)
//   help start      → help for the `start` verb
//   help bogus      → error + general usage
//
// `showHelp` delegates to the commander `Command` that owns the requested
// verb, so the output stays exactly in sync with the CLI definition. Output
// goes to stdout (via the injected `out`, defaulting to console.log) so it can
// be paged or piped like git's own help.
export function showHelp(command, program, {out = console.log} = {}) {
  if (command) {
    const target = program.commands.find((cmd) => cmd.name() === command)
    if (!target) {
      console.error(`slopbox: no help for unknown command "${command}"`)
      out(program.helpInformation())
      process.exitCode = 1
      return
    }
    out(target.helpInformation())
    return
  }

  out(program.helpInformation())
}
