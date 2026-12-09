import type {
  CommandContext,
  CommandImplementation,
  JSONCommandSpec,
} from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { CommandProgress } from '@noemata/commands/command_io.ts';
import type { CommandName } from '@noemata/commands/command_name.ts';
import type { CommandFormat } from '@noemata/commands/command_results.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { commandPath, type CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';
import { base64ToUint8Array } from '@noemata/std/base64.ts';
import type { Table } from '@noemata/table/table.ts';
import { tableFromIPCBytes } from '@noemata/table/table_ipc.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { ResponseError } from '@noemata/tinyschema/oats';

type Validator = ReturnType<typeof createValidatorFromSchema>;

/** The `outcome` of a command run's event stream. */
type CommandOutcomeDTO = Extract<CommandEventDTO, { outcome: unknown }>['outcome'];

/**
 * Creates an implementation that sends the command's arguments to the API
 * server and reads the event stream of the run. It sends output and progress
 * events to `context.io` and structured events to `context.emit`. The `json`
 * function returns the outcome's JSON result. A spec with `arrow: true` also
 * gets an `arrow` function, which requests `result_format: 'arrow'` and decodes the
 * outcome's base64-encoded Arrow IPC stream. A `failed` event throws
 * {@link CommandFailedError} with the server's status code. Aborting the
 * signal ends the request and stops the server command.
 */
export function createServerCommand<O, R, E, A extends boolean = false>(
  client: APIClient,
  spec: JSONCommandSpec<CommandName, O, R, E, A>,
): CommandImplementation<O, { json: R } & (A extends true ? { arrow: Table } : {}), E, unknown> {
  // Compile schemas on the first server run; local runs do not need validators.
  let validators: { result: Validator; events: Validator | null } | null = null;
  const validatorsOf = () =>
    (validators ??= {
      result: createValidatorFromSchema(spec.json),
      events: spec.events === undefined ? null : createValidatorFromSchema(spec.events),
    });
  /** Runs the command in `format` and returns the outcome of its event stream. */
  const run = async (
    { args, io, signal, emit }: CommandContext<O, E, unknown>,
    format: CommandFormat,
  ): Promise<CommandOutcomeDTO> => {
    signal.throwIfAborted();
    const { events } = validatorsOf();
    const { data: stream } = await client.post(commandPath(spec.name), {
      json: { result_format: format, args },
      signal,
      retry: 0,
      // A command can outlast the HTTP client's ordinary request timeout.
      timeout: false,
    });
    const progress = new Map<number, CommandProgress>();
    for await (const event of stream) {
      if ('intro' in event) {
        io.intro(event.intro.title);
      } else if ('outro' in event) {
        io.outro(event.outro.message);
      } else if ('note' in event) {
        io.note(event.note.message, event.note.title);
      } else if ('log' in event) {
        io.log(event.log.level, event.log.message);
      } else if ('progress' in event) {
        const { id, message, total } = event.progress;
        progress.set(id, io.progress(message, total === null ? {} : { total }));
      } else if ('progress_update' in event) {
        const { id, current, total, message } = event.progress_update;
        progress.get(id)?.update(current, total === null ? { message } : { total, message });
      } else if ('progress_done' in event) {
        progress.get(event.progress_done.id)?.stop(event.progress_done.message);
        progress.delete(event.progress_done.id);
      } else if ('event' in event) {
        if (events === null || !events.validate(event.event).valid) {
          throw invalidResponse(spec.title, 'event');
        }
        // The validator confirmed that the event matches the spec's events schema.
        emit(event.event as E);
      } else if ('outcome' in event) {
        return event.outcome;
      } else {
        const { code, status_code: statusCode, message } = event.failed;
        throw new CommandFailedError(message, {
          statusCode,
          cause: new ResponseError(message, { code, statusCode }),
        });
      }
    }
    signal.throwIfAborted();
    throw new CommandFailedError('The server closed the connection before the command finished.', {
      statusCode: 502,
    });
  };
  const json = async (context: CommandContext<O, E, unknown>): Promise<R> => {
    const outcome = await run(context, 'json');
    if (!('json' in outcome) || !validatorsOf().result.validate(outcome.json).valid) {
      throw invalidResponse(spec.title, 'result');
    }
    // The validator confirmed that the result matches the spec's JSON schema.
    return outcome.json as R;
  };
  const arrow = async (context: CommandContext<O, E, unknown>): Promise<Table> => {
    const outcome = await run(context, 'arrow');
    if (!('arrow' in outcome)) {
      throw invalidResponse(spec.title, 'result');
    }
    return tableFromIPCBytes(base64ToUint8Array(outcome.arrow));
  };
  // A spec with `arrow: true` has `A` true, so the implementation has both functions.
  return (spec.arrow === true ? { json, arrow } : { json }) as CommandImplementation<
    O,
    { json: R } & (A extends true ? { arrow: Table } : {}),
    E,
    unknown
  >;
}

function invalidResponse(title: string, part: 'event' | 'result'): CommandFailedError {
  return new CommandFailedError(
    `The server sent a ${part} that does not match the schema of ${title}.`,
    { statusCode: 502 },
  );
}
