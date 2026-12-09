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
  { log: string } | CommandProgressEvent | { outcome: unknown } | { failed: { message: string } };

/** Runs a named command with its arguments and emits run events. */
export interface CommandRunner {
  run(
    command: string,
    args: Record<string, unknown>,
    format: CommandFormat,
  ): Observable<CommandRunEvent>;
}
