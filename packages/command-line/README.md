# @noemata/command-line

Runs `@noemata/commands` commands from a Node.js command line.

- `runCommandLine(registry, reporters, args, streams, { signal, host })` prints the command list when no command is given or the first argument is `help`. It prints command help for `--help` or `-h` before `--` in the command arguments. Otherwise it runs the command, passes its arguments and result to its reporter, prints the report's `summary`, and returns the report's `exitCode`. Request, input, and command errors return 1; a cancelled prompt returns 130.
- The command line runs the `json` format. `CommandLineReporters<C>` requires a reporter for every command with a JSON result in a registry with the command types `C` (`CommandTypesOf<typeof registry>`). A reporter returns `{ summary, exitCode }`, such as exit code 1 for a listing with error rows. `registerCommandGroup` commands use `reportCommandGroup`.
- `resolveCLICommand` matches the longest command path, including when flags appear before, between, or after command words. Declared value flags consume their values; `--` ends command and flag recognition.
- `parseCommandArguments` maps tokens to the option keys declared by `spec.cli`. Value flags accept `--flag value` and `--flag=value`; use the latter for values beginning with a dash. `--help` or `-h` before `--` prints the command's help.
- `createStreamCommandIO` prompts through `@clack/prompts` on stderr when stdin and stderr are TTYs. Otherwise, it uses the non-interactive IO from `@noemata/commands`. Intro, outro, and log messages go to stdout, one per line. A note's title goes on the line before its message. Warnings and errors go to stderr; other logs go to stdout.
