# @noemata/commands

Commands declare argument and result schemas and use `CommandIO` for input and output. Implementations receive an abort signal and return results in their declared formats. They do not read terminal state or exit the process. Findings such as rows with errors or validation issues belong in the result; each host decides how to present them.

A command returns its result in one or both formats:

- `json`: the spec declares the schema of the JSON result in `json`.
- `arrow`: the spec sets `arrow: true`, and the result is a `Table` from `@noemata/table`. An implementation with no rows returns an empty table with its column types. The JSON result and the table don't have to share a schema.

`CommandSpec<N, O, J, E, A>` names the JSON result type `J` (`never` for a command without one) and `A`, which is `true` for a command with an Arrow result. The implementation has one function per format, such as `{ json: async (context) => result }`. A run names its format, as in `registry.run('resource/list', 'json', args, context)`, and calls only that format's function. A request for a format the spec does not declare throws `CommandRequestError` before the implementation loads.

Commands translate expected domain failures into `CommandFailedError`, preserving the original error as `cause`. Throw it when the command could not do its work. Hosts display its message as a failed execution. Unexpected errors propagate unchanged; cancellation retains the command signal’s reason.

A `CommandFailedError` may set `statusCode`, such as 409 for a conflict. The server uses that status for the failure response and defaults to 400. The CLI exits with 1 for either status.

A spec declares a command without naming its implementation or host dependencies. Each host, such as the CLI or API server, creates its own `CommandRegistry<C, H>` and registers each spec with an adapter that calls shared code. `H` is the type of the dependencies passed to each run as `context.host`. A host can open a dependency, such as a frame store, on first use and dispose it when the run ends. A host without run-time dependencies uses `null`.

A spec may declare an `events` schema for structured events sent through `context.emit`. The server streams these events; the CLI drops them. Use `io.intro` to start output with a title, `io.note` to write a titled block such as a summary before a confirmation, `io.log` to write a line, and `io.outro` to end output with a message. Use `io.progress` to report progress. Hosts that show only the result can use `SILENT_COMMAND_OUTPUT` to discard command output.

## Input

- `select` returns one offered value. `multiselect` returns distinct offered values; set `required: true` to require a selection.
- `confirm` returns a boolean. `text` and `secret` return strings unchanged, including whitespace. Set `required: true` to reject an empty string.
- `number` returns a finite number. Set `integer: true` to reject fractions; `minimum` and `maximum` are inclusive bounds.
- `date` accepts a date (`2026-10-21`) or a date-time with a `Z` or `±HH:MM` zone (`2026-10-21T09:30:00Z`). The validated answer is returned unchanged.
- `duration` accepts a positive integer count followed by `ms`, `s`, `m`, `h`, or `d`, such as `5m`. The validated answer is returned unchanged.
- The terminal adapter prompts for numbers, dates, and durations as text and validates answers while the user edits.
- String validators are synchronous, side-effect-free functions returning an error message or `null`. Messages must not contain secret values. Hosts validate unattended answers as well as interactive input.
- `initialValue`, `initialValues`, and `placeholder` configure interactive presentation. Every prompt separately declares `nonInteractive: { answer }` or `{ abort }`; unattended runs do not use interactive initial values.
- `secret` uses masked terminal input and has no initial-value field. Adapters do not log answers. Commands must keep secret answers out of logs and results.
- Bind each IO adapter to the command's lifetime signal. Cancellation stops active prompts and rejects subsequent ones. Use one prompt at a time on a terminal.
- An unattended abort throws `CommandAbortedError`. Invalid unattended answers throw `CommandInputError`. User cancellation throws `CommandCancelledError`; signal cancellation propagates the signal's reason.

`createNonInteractiveCommandIO(output, signal)` works without terminal dependencies. `@noemata/command-line` supplies the terminal adapter. Other hosts can implement `CommandIO` for their input surfaces.

CLI specs declare positional keys, boolean flags, string-valued flags, and JSON-valued flags through `CommandCLIArguments`. Value flags accept `--flag value` and `--flag=value`; use the latter when a value begins with a dash. The parser converts JSON flag values before option validation and rejects invalid JSON. `@noemata/command-line` applies these declarations without command-specific logic.
