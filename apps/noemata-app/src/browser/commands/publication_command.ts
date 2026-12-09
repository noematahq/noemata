import type { CommandImplementation } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { phasedRun, type CommandOperations } from '@noemata/commands/command_phases.ts';
import {
  publishCommand,
  type PublicationReads,
  type PublicationWrites,
} from '@noemata/deployment/publication/publish_command.ts';
import type {
  DraftStatusResponse,
  PreviewOptions,
  PreviewResponse,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { ResponseError } from '@noemata/tinyschema/oats';
import type { PublishCommandOptions, StatusOptions } from '@noemata/specs/commands/publication.ts';
import type { PublicationAPI } from './publication_api.ts';

/** Converts server response failures to command failures. Other errors reach the command unchanged. */
async function requested<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  try {
    return await request();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ResponseError) {
      throw new CommandFailedError(error.message, { cause: error });
    }
    throw error;
  }
}

/** Returns operations that plan and publish the saved draft through `api`. */
export function publicationOperations(
  api: PublicationAPI,
): CommandOperations<PublicationReads, PublicationWrites> {
  return {
    reads: {
      plan: (options, signal) =>
        requested(signal, () => api.publish({ ...options, dry_run: true }, signal)),
    },
    writes: { publish: (options, signal) => requested(signal, () => api.publish(options, signal)) },
  };
}

/** Runs `publish` on the saved draft with the caller's `io`. */
export function createPublishCommand(
  api: PublicationAPI,
): CommandImplementation<PublishCommandOptions, { json: PublishResponse }, never, unknown> {
  return { json: phasedRun(publishCommand, publicationOperations(api)) };
}

/** Returns the structured plan of a preview of the saved draft's publication. */
export function createPreviewCommand(
  api: PublicationAPI,
): CommandImplementation<PreviewOptions, { json: PreviewResponse }, never, unknown> {
  return { json: ({ args, signal }) => requested(signal, () => api.preview(args, signal)) };
}

/** Returns the saved draft's file changes and conflicts. */
export function createStatusCommand(
  api: PublicationAPI,
): CommandImplementation<StatusOptions, { json: DraftStatusResponse }, never, unknown> {
  return { json: ({ signal }) => requested(signal, () => api.status(signal)) };
}
