import { CommandAbortedError, CommandRequestError } from '@noemata/commands/command_errors.ts';
import { CommandInputError } from '@noemata/commands/command_input_errors.ts';
import { commandKey } from '@noemata/commands/command_name.ts';
import type { CommandHostRegistry } from '@noemata/commands/command_registry.ts';
import { publicationCatalogPlanner } from '@noemata/deployment/publication/catalog_planner.ts';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import {
  commandPath,
  commandRunOperation,
  type CommandEventDTO,
} from '@noemata/specs/api/commands/command_specs.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { Table } from '@noemata/table/table.ts';
import { tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import { uint8ArrayToBase64 } from '@noemata/std/base64.ts';
import { BadRequestError, InternalError } from '@noemata/tinyschema/oats';
import type { AuthenticatedAPI } from '../auth/auth_context.ts';
import { apiRequestFileLayers } from '../working_directory/register_working_directory_routes.ts';
import { createJSONEventStream, failureEventOf } from '../json_event_stream.ts';
import { createServerCredentialClient } from '../server_credential_client.ts';
import { openUserEngine } from '../deployment/open_user_engine.ts';
import { createEventCommandIO } from './event_command_io.ts';
import { createServerCommandHost, type ServerCommandHost } from './server_commands.ts';
import { serverPlanDemandDriver } from './server_plan_demand_driver.ts';

const ARROW_STREAM = 'application/vnd.apache.arrow.stream';

/**
 * Registers `POST /internal/commands/<words>` for each command in
 * `deps.commands`, such as `/internal/commands/workflow/list`. When the
 * `Accept` header includes `application/vnd.apache.arrow.stream`, the route
 * runs the command's `arrow` format and returns the table as Arrow IPC bytes.
 * Failures return their error status, and a body that sets `result_format` returns
 * `400`. Other requests receive streamed output, structured events, and a
 * final outcome or failure. The outcome holds the result in the body's
 * `result_format`: the JSON result in `json`, or the base64-encoded Arrow IPC stream of the
 * table for `arrow`. A command that reads files opens the requesting user's
 * draft through `context.host.frameStore`. A run stops on client disconnect
 * unless `continue_on_disconnect` is true. The server lifetime always bounds
 * the run.
 */
export function registerCommandRoutes(
  api: AuthenticatedAPI,
  deps: {
    commands: CommandHostRegistry<ServerCommandHost>;
    fileLayers: APIRequestFileLayerFactory;
    /** The resource checks of the server's database driver, which a workflow plan resolves resources with. */
    resourceChecks: (deployment: string) => Promise<ResourceChecks>;
    /** Aborts when the server stops. */
    lifetime: AbortSignal;
  },
) {
  for (const spec of deps.commands.specs()) {
    const key = commandKey(spec.name);
    api.post(
      commandPath(spec.name),
      { spec: commandRunOperation(spec) },
      async (request, response) => {
        const { context } = request;
        const { continue_on_disconnect = false, result_format: format, args } = request.params.body;
        const connection = AbortSignal.any([context.signal, deps.lifetime]);
        const signal = continue_on_disconnect ? deps.lifetime : connection;
        const credentials = createServerCredentialClient(context);
        /** The host of one run; `resources` disposes what the run opens. */
        const openHost = (resources: AsyncDisposableStack) =>
          createServerCommandHost({
            layersFor: async (revision) => {
              const opened = await apiRequestFileLayers(deps.fileLayers, context, revision, signal);
              const { username } = context.user;
              const resourceChecks = await deps.resourceChecks(context.config.deployment.name);
              return {
                ...opened,
                dialect: resourceChecks.dialect,
                planner: publicationCatalogPlanner({
                  draft: opened.draft,
                  history: opened.history,
                  resourceChecks,
                  credentials,
                  author: { name: username, username },
                  noemataVersion: context.config.telemetry.service_version ?? null,
                }),
              };
            },
            openEngine: (areaLayers) => openUserEngine(context, areaLayers, signal),
            driver: () => serverPlanDemandDriver(context.config),
            store: { credentials },
            credentials,
            resources,
            signal,
          });
        if (request.headers.accept?.includes(ARROW_STREAM) === true) {
          if (format !== undefined) {
            throw new BadRequestError(
              `result_format applies only to event-stream requests; omit it when accepting ${ARROW_STREAM}`,
            );
          }
          // Disposes the dependencies that the command opened when the run ends.
          await using resources = new AsyncDisposableStack();
          const table = await deps.commands
            .runRequest({ [key]: args }, 'arrow', {
              io: createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, signal),
              signal,
              host: openHost(resources),
              emit: () => {},
            })
            .catch((error: unknown) => {
              throw commandErrorOf(error);
            });
          return response.reply(200).arrow(tableToIPCBytes(arrowTableOf(key, table)));
        }
        const events = createJSONEventStream<CommandEventDTO>({
          signal: connection,
          run: async (write) => {
            // Disposes the dependencies that the command opened when the run ends.
            await using resources = new AsyncDisposableStack();
            try {
              const result = await deps.commands.runRequest({ [key]: args }, format ?? 'json', {
                io: createEventCommandIO(write, signal),
                signal,
                host: openHost(resources),
                emit: (event) => write({ event }),
              });
              write({
                outcome:
                  format === 'arrow'
                    ? { arrow: uint8ArrayToBase64(tableToIPCBytes(arrowTableOf(key, result))) }
                    : { json: result },
              });
            } catch (error) {
              // Log failures from runs that outlive their client connection.
              if (connection.aborted && !signal.aborted) {
                context.logger.error(`Command ${key} failed after the client disconnected`, {
                  error,
                });
              }
              throw error;
            }
          },
          failed: (error) => failureEventOf(commandErrorOf(error)),
        });
        return response.reply(200).eventStream(events);
      },
    );
  }
}

/** Returns `result` when it is a table, and otherwise throws an internal error. */
function arrowTableOf(key: string, result: unknown): Table {
  if (!(result instanceof Table)) {
    throw new InternalError(`Command ${key} returned an Arrow result that is not a table`);
  }
  return result;
}

/**
 * Returns a `400` response error for a request, input, or abort error of a
 * command. A `CommandFailedError` carries its own `statusCode`.
 */
function commandErrorOf(error: unknown): unknown {
  if (
    CommandRequestError.is(error) ||
    CommandInputError.is(error) ||
    CommandAbortedError.is(error)
  ) {
    return new BadRequestError(error.message, { cause: error });
  }
  return error;
}
