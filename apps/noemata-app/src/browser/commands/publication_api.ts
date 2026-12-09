import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type {
  DraftStatusResponse,
  PreviewOptions,
  PreviewResponse,
  PublishOptions,
  PublishResponse,
  ValidationResponse,
  ValidationUpdateDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { ResponseError } from '@noemata/tinyschema/oats';

/** Receives the `validated` and `progress` events of a validation. */
export type ValidationUpdateListener = ((update: ValidationUpdateDTO) => void) | null;

/** API calls for publishing, previewing, and validating the authenticated user's saved draft. */
export interface PublicationAPI {
  /** Publishes the draft, or validates and plans it without writing when `dry_run` is true. Refuses drafts with conflicts. */
  publish(options: PublishOptions, signal: AbortSignal): Promise<PublishResponse>;
  /** Compares the draft's workflow, resource, connector, and secret definitions with the served revision. Refuses drafts with conflicts. */
  preview(options: PreviewOptions, signal: AbortSignal): Promise<PreviewResponse>;
  /** Lists the draft's file changes and conflicts against the latest revision. */
  status(signal: AbortSignal): Promise<DraftStatusResponse>;
  /** Validates the draft statically. */
  validate(signal: AbortSignal, onUpdate: ValidationUpdateListener): Promise<ValidationResponse>;
  /** Validates the draft and renders each frame against live data. */
  test(signal: AbortSignal, onUpdate: ValidationUpdateListener): Promise<ValidationResponse>;
}

/**
 * Sends publication requests through the authenticated API client. A streamed
 * request resolves with the stream's `result` event and rejects with a
 * `ResponseError` for a `failed` event or when the stream ends without a
 * result.
 */
export function createPublicationAPI(client: APIClient): PublicationAPI {
  const resultOf = async <TResult>(
    events: AsyncIterable<
      | { result: TResult }
      | { failed: { code: string; status_code: number; message: string } }
      | ValidationUpdateDTO
    >,
    signal: AbortSignal,
    onUpdate: ValidationUpdateListener,
  ): Promise<TResult> => {
    for await (const event of events) {
      if ('result' in event) {
        return event.result;
      }
      if ('failed' in event) {
        const { code, status_code: statusCode, message } = event.failed;
        throw new ResponseError(message, { code, statusCode });
      }
      onUpdate?.(event);
    }
    signal.throwIfAborted();
    throw new ResponseError('The server closed the connection before the request finished.', {
      code: 'incomplete_response',
      statusCode: 502,
    });
  };
  // Resource installation and frame rendering can outlast the HTTP client's ordinary request timeout.
  const transport = { retry: 0, timeout: false } as const;
  const check = async (
    path: '/internal/deployment/validate' | '/internal/deployment/test',
    signal: AbortSignal,
    onUpdate: ValidationUpdateListener,
  ) => {
    signal.throwIfAborted();
    const { data } = await client.post(path, { signal, ...transport });
    return resultOf(data, signal, onUpdate);
  };
  return {
    publish: async (options, signal) => {
      signal.throwIfAborted();
      const { data } = await client.post('/internal/deployment/publish', {
        json: options,
        signal,
        ...transport,
      });
      return resultOf(data, signal, null);
    },
    preview: async (options, signal) => {
      signal.throwIfAborted();
      const { data } = await client.post('/internal/deployment/preview', {
        json: options,
        signal,
        ...transport,
      });
      return data;
    },
    status: async (signal) => {
      const { data } = await client.get('/internal/deployment/status', { signal });
      return data;
    },
    validate: (signal, onUpdate) => check('/internal/deployment/validate', signal, onUpdate),
    test: (signal, onUpdate) => check('/internal/deployment/test', signal, onUpdate),
  };
}
