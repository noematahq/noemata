import type { CommandDescriptor } from '@noemata/commands/command.ts';
import type { CommandLogLevel } from '@noemata/commands/command_io.ts';
import type { CommandProgressEvent } from '@noemata/commands/command_progress.ts';
import { commandKey, type CommandName } from '@noemata/commands/command_name.ts';
import type { CommandFormat } from '@noemata/commands/command_results.ts';
import { ts, type Schema } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { defaultErrorResponses, failureDTOSchema, type FailureDTO } from '../common/errors.ts';

/** A command route path under `/internal/commands/`. */
export type CommandPath = `/internal/commands/${string}`;

/** Returns the route path for `name`, such as `/internal/commands/workflow/list`. */
export function commandPath(name: CommandName): CommandPath {
  return `/internal/commands/${commandKey(name)}`;
}

/** The body of a request to run a command. */
interface CommandRunRequest {
  /**
   * Continues the command after client disconnect until completion or server
   * shutdown. The event stream still ends on disconnect. Defaults to `false`.
   */
  continue_on_disconnect?: boolean;
  /**
   * The format of the result in the event stream's `outcome` event. `arrow`
   * requires a command whose spec declares an Arrow result. Defaults to
   * `json`. A request that accepts an Arrow IPC stream cannot set `result_format`.
   */
  result_format?: CommandFormat;
  /** Command arguments, validated against the command's options schema. */
  args: unknown;
}

/**
 * An event in a command run's stream. `intro`, `outro`, `note`, and `log`
 * carry text output from the corresponding `CommandOutput` methods.
 * {@link CommandProgressEvent} reports a progress indicator. `event` carries a
 * structured event described by the command spec's `events` schema. The stream
 * ends with one `outcome` or `failed` event. An `outcome` holds the JSON
 * result in `json`, or the base64-encoded Arrow IPC stream of the result table in
 * `arrow` when the request sets `result_format: 'arrow'`.
 */
export type CommandEventDTO =
  | { intro: { title: string } }
  | { outro: { message: string } }
  | { note: { title: string; message: string } }
  | { log: { level: CommandLogLevel; message: string } }
  | { event: unknown }
  | CommandProgressEvent
  | { outcome: { json: unknown } | { arrow: string } }
  | { failed: FailureDTO };

// The schemas below are annotated instead of checked with `ts.exact`, because
// `unknown` fields (`args`, `json`, `event`) defeat its strict check.

function commandEventSchema(events: Schema): Schema<CommandEventDTO> {
  return ts.oneOf([
    ts.robject({ intro: ts.robject({ title: ts.string() }) }),
    ts.robject({ outro: ts.robject({ message: ts.string() }) }),
    ts.robject({ note: ts.robject({ title: ts.string(), message: ts.string() }) }),
    ts.robject({
      log: ts.robject({
        level: ts.string({ enum: ts.enum('info', 'step', 'warn', 'error') }),
        message: ts.string(),
      }),
    }),
    ts.robject({ event: events }),
    ts.robject({
      progress: ts.robject({
        id: ts.number(),
        message: ts.string(),
        total: ts.oneOf([ts.number(), ts.null()]),
      }),
    }),
    ts.robject({
      progress_update: ts.robject({
        id: ts.number(),
        current: ts.number(),
        total: ts.oneOf([ts.number(), ts.null()]),
        message: ts.string(),
      }),
    }),
    ts.robject({ progress_done: ts.robject({ id: ts.number(), message: ts.string() }) }),
    ts.robject({
      outcome: ts.oneOf([ts.robject({ json: ts.any() }), ts.robject({ arrow: ts.string() })]),
    }),
    ts.robject({ failed: failureDTOSchema }),
  ]);
}

function commandRunRequestSchema(spec: CommandDescriptor): Schema<CommandRunRequest> {
  const formats: CommandFormat[] = spec.arrow === true ? ['json', 'arrow'] : ['json'];
  return ts.object(
    {
      continue_on_disconnect: ts.boolean(),
      result_format: ts.string({ enum: ts.enum(...formats) }),
      args: spec.options,
    },
    { required: ['args'], additionalProperties: false },
  );
}

/**
 * Returns the route operation of `spec`: a request whose `args` match the
 * command's options. The request's `Accept` header selects the response:
 * `application/vnd.apache.arrow.stream` returns the command's Arrow result as
 * an Arrow IPC stream. Other requests receive a stream of `CommandEventDTO`
 * whose `event` entries match the command's `events` schema, with the result
 * in the request's `result_format`. The server returns an error status for invalid
 * arguments and for any Arrow IPC request failure.
 */
export function commandRunOperation(spec: CommandDescriptor) {
  return oats.operation({
    requestBody: oats.requestBody({
      content: oats.json({ schema: commandRunRequestSchema(spec) }),
    }),
    responses: oats.responses({
      '200': oats.response({
        content: {
          ...oats.eventStream({ schema: commandEventSchema(spec.events ?? ts.any()) }),
          ...oats.arrow(),
        },
      }),
      ...defaultErrorResponses,
    }),
  });
}

/** The operation of a command route. */
type CommandRunOperation = ReturnType<typeof commandRunOperation>;

/** One route per command, at the path that {@link commandPath} returns. */
export type CommandPaths = Record<CommandPath, { post: CommandRunOperation }>;
