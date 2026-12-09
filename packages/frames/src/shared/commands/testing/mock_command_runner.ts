import { type Observable, throwError } from 'rxjs';
import type { CommandFormat } from '@noemata/commands/command_results.ts';
import type { CommandRunEvent, CommandRunner } from '../command_runner.ts';

/**
 * A runner for tests whose frames run no commands. A run errors, so a test
 * that reaches `@expr/command` fails with a message instead of hanging.
 */
export function createMockCommandRunner(): CommandRunner {
  return {
    run: (command) =>
      throwError(
        () =>
          new Error(
            `This test's frame resolver runs no commands; pass a recording runner to run "${command}".`,
          ),
      ),
  };
}

/** Records each call and returns `events` for every run. */
export function recordingCommandRunner(events: Observable<CommandRunEvent>) {
  const calls: Array<{ command: string; args: Record<string, unknown>; format: CommandFormat }> =
    [];
  const runner: CommandRunner = {
    run(command, args, format) {
      calls.push({ command, args, format });
      return events;
    },
  };
  return { runner, calls };
}
