import { Observable } from 'rxjs';
import type { CommandHostRegistry } from '@noemata/commands/command_registry.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { createProgressEvents } from '@noemata/commands/command_progress.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import type { CommandRunEvent, CommandRunner } from './command_runner.ts';

/**
 * Returns a {@link CommandRunner} over `registry`. Each run gets its host from
 * `host`. The run's signal aborts when the subscription ends. Intros, outros,
 * and log lines become `log` events. A note becomes a `log` event with its
 * title on the line before its message. Progress indicators emit the events of
 * {@link createProgressEvents}. Structured events become `log`
 * events containing JSON. A finished command emits an `outcome` event with its
 * result in the requested format. A command that throws `CommandFailedError`
 * emits a `failed` event with the error message. Other errors error the stream.
 * Prompts take their unattended answer.
 */
export function createRegistryCommandRunner<H>(
  registry: CommandHostRegistry<H>,
  host: () => H,
): CommandRunner {
  return {
    run(command, args, format) {
      return new Observable<CommandRunEvent>((subscriber) => {
        const controller = new AbortController();
        const { signal } = controller;
        const io = createNonInteractiveCommandIO(
          {
            intro: (title) => subscriber.next({ log: title }),
            outro: (message) => subscriber.next({ log: message }),
            note: (message, title) => subscriber.next({ log: `${title}\n${message}` }),
            log: (_level, message) => subscriber.next({ log: message }),
            progress: createProgressEvents((event) => subscriber.next(event)),
          },
          signal,
        );
        registry
          .runRequest({ [command]: args }, format, {
            io,
            signal,
            host: host(),
            emit: (event) => subscriber.next({ log: JSON.stringify(event) }),
          })
          .then((result) => {
            subscriber.next({ outcome: result });
            subscriber.complete();
          })
          .catch((error: unknown) => {
            if (signal.aborted) {
              return;
            }
            if (CommandFailedError.is(error)) {
              subscriber.next({
                failed: {
                  message: error.message,
                  ...(error.option !== null && { option: error.option }),
                },
              });
              subscriber.complete();
            } else {
              subscriber.error(error);
            }
          });
        return () => controller.abort();
      });
    },
  };
}
