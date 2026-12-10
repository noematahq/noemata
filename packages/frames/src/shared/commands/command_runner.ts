import type { Observable } from 'rxjs';
import type { CommandProgressEvent } from '@noemata/commands/command_progress.ts';
import type { CommandFormat } from '@noemata/commands/command_results.ts';

/**
 * Events emitted while a command runs. A {@link CommandProgressEvent} reports a
 * progress indicator's start, each count update, or closing message. An `outcome`
 * event holds the result in the requested format: the JSON result, or a
 * `Table` for `arrow`.
 */
export type CommandRunEvent =
  { log: string } | CommandProgressEvent | { outcome: unknown } | { failed: CommandFailure };

/** A failed run: the message, and the command option it concerns when the command names one. */
export interface CommandFailure {
  message: string;
  /** The option as a dotted path, such as `name` or `params.owner`. */
  option?: string;
}

/** Runs a named command with its arguments and emits run events. */
export interface CommandRunner {
  run(
    command: string,
    args: Record<string, unknown>,
    format: CommandFormat,
  ): Observable<CommandRunEvent>;
}
