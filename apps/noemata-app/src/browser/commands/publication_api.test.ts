// @vitest-environment happy-dom
import ky from 'ky';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@noemata/api-client/create_client.ts';
import type { APISpec } from '@noemata/specs/api/api.ts';
import type {
  PreviewResponse,
  PublishProgressDTO,
  PublishResponse,
  ValidationEventDTO,
  ValidationUpdateDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { eventStreamResponse } from '../testing/event_stream_response.ts';
import { createPublicationAPI } from './publication_api.ts';

const SERVED = { id: 'base', generation: 0 };

const PREVIEW: PreviewResponse = {
  served: SERVED,
  objects: { workflows: [], resources: [], connectors: [], secrets: [] },
  unresolved: [],
  issues: null,
  tables: null,
};

const PLANNED: PublishResponse = {
  served: SERVED,
  changes: [],
  behind: [],
  local: [],
  conflicts: [],
  resources: null,
  workflows: { changes: [], issues: [] },
  outcome: 'planned',
  published: null,
  issues: [],
  required_version_bump: null,
};

const PROGRESS: PublishProgressDTO = {
  target: '@frames/a',
  state: 'default',
  index: 1,
  total: 2,
  failed: 0,
};

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
  vi.unstubAllGlobals();
});

describe('publication API', () => {
  it('sends each operation to its route and preserves the authenticated transport settings', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      const path = new URL(request.url).pathname;
      sent.push({
        path,
        authorization: request.headers.get('authorization'),
        body: request.body === null ? null : await request.json(),
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return path === '/internal/deployment/preview'
        ? Response.json(PREVIEW)
        : eventStreamResponse([
            { result: path.endsWith('publish') ? PLANNED : { ok: true, issues: [] } },
          ]);
    });
    const retries: (number | undefined)[] = [];
    const api = createPublicationAPI(
      createClient<APISpec>(
        ky.create({
          headers: { authorization: 'Bearer existing-session' },
          timeout: 1,
          hooks: {
            beforeRequest: [
              (_request, options) => {
                retries.push(options.retry.limit);
              },
            ],
          },
        }),
      ),
    );
    const results = {
      preview: await api.preview({ changed: true }, lifetime.signal),
      publish: await api.publish({ message: 'Update', dry_run: true }, lifetime.signal),
      validate: await api.validate(lifetime.signal, null),
      test: await api.test(lifetime.signal, null),
    };
    const authorization = 'Bearer existing-session';
    expect({ sent, results, retries }).toEqual({
      sent: [
        { path: '/internal/deployment/preview', authorization, body: { changed: true } },
        {
          path: '/internal/deployment/publish',
          authorization,
          body: { message: 'Update', dry_run: true },
        },
        { path: '/internal/deployment/validate', authorization, body: null },
        { path: '/internal/deployment/test', authorization, body: null },
      ],
      results: {
        preview: PREVIEW,
        publish: PLANNED,
        validate: { ok: true, issues: [] },
        test: { ok: true, issues: [] },
      },
      retries: [0, 0, 0, 0],
    });
  });
  it('reports updates, and rejects with the failure or when the stream has no result', async () => {
    const responses = [
      [{ validated: { issues: [] } }, { progress: PROGRESS }, { result: { ok: true, issues: [] } }],
      [{ failed: { code: 'conflict', status_code: 409, message: 'A newer revision exists.' } }],
      [{ progress: PROGRESS }],
    ] satisfies ValidationEventDTO[][];
    vi.stubGlobal('fetch', async () => eventStreamResponse(responses.shift()!));
    const api = createPublicationAPI(createClient<APISpec>(ky.create()));
    const updates: ValidationUpdateDTO[] = [];
    const settled = [];
    for (let request = 0; request < 3; request += 1) {
      settled.push(
        await api
          .test(lifetime.signal, (update) => updates.push(update))
          .then(
            ({ ok }) => ({ ok }),
            ({ code, statusCode, message }) => ({ code, statusCode, message }),
          ),
      );
    }
    expect({ updates, settled }).toEqual({
      updates: [{ validated: { issues: [] } }, { progress: PROGRESS }, { progress: PROGRESS }],
      settled: [
        { ok: true },
        { code: 'conflict', statusCode: 409, message: 'A newer revision exists.' },
        {
          code: 'incomplete_response',
          statusCode: 502,
          message: 'The server closed the connection before the request finished.',
        },
      ],
    });
  });
  it('aborts an outstanding request with the caller', async () => {
    vi.stubGlobal(
      'fetch',
      async (request: Request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
          lifetime.abort();
        }),
    );
    const api = createPublicationAPI(createClient<APISpec>(ky.create()));
    await expect(api.publish({}, lifetime.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
