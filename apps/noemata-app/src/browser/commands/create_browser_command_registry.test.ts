import ky from 'ky';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@noemata/api-client/create_client.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { APISpec } from '@noemata/specs/api/api.ts';
import type { CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import { ResponseError } from '@noemata/tinyschema/oats';
import type {
  PreviewResponse,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { resourceAnalysisTable } from '@noemata/frames/shared/commands/resource_analysis_table.ts';
import { uint8ArrayToBase64 } from '@noemata/std/base64.ts';
import { tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { eventStreamResponse } from '../testing/event_stream_response.ts';
import type { PublicationAPI } from './publication_api.ts';
import { createBrowserCommandRegistry } from './create_browser_command_registry.ts';

const REVISION = {
  served: { id: 'base', generation: 0 },
  changes: [{ path: '@frames/notes.md', kind: 'modified' }] satisfies PublishResponse['changes'],
  behind: [],
  local: [],
};

const PREVIEW: PreviewResponse = {
  served: REVISION.served,
  objects: { workflows: [], resources: [], connectors: [], secrets: [] },
  unresolved: [],
  issues: null,
  tables: null,
};

const report = (outcome: PublishResponse['outcome']): PublishResponse => ({
  ...REVISION,
  conflicts: [],
  resources: null,
  workflows: { changes: [], issues: [] },
  outcome,
  published: outcome === 'published' ? { id: 'next', generation: 1 } : null,
  issues: [],
  required_version_bump: null,
});

const EMPTY_STORE = (await createFrameFixture({})).store();
const PINNED = { pinned: { id: 'r1' } };

describe('browser publication registry', () => {
  let lifetime: AbortController;
  const publish = vi.fn<PublicationAPI['publish']>();
  const preview = vi.fn<PublicationAPI['preview']>();
  const status = vi.fn<PublicationAPI['status']>();
  const validate = vi.fn<PublicationAPI['validate']>();
  const test = vi.fn<PublicationAPI['test']>();
  beforeEach(() => {
    lifetime = new AbortController();
    publish.mockReset().mockResolvedValue(report('published'));
    preview.mockReset().mockResolvedValue(PREVIEW);
  });
  afterEach(() => lifetime.abort());
  function setup() {
    return {
      registry: createBrowserCommandRegistry(createClient<APISpec>(ky.create()), {
        publish,
        preview,
        status,
        validate,
        test,
      }),
      context: {
        signal: lifetime.signal,
        host: {
          frameStore: EMPTY_STORE,
          revision: () => PINNED,
          credentials: statusCredentialClient(async () => []),
          workspace: async () => {
            throw new Error('Publication opens no workspace');
          },
        },
        emit: () => {},
        io: createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, lifetime.signal),
      },
    };
  }
  it('exposes schemas, plans before publishing, and delegates preview separately', async () => {
    const { registry, context } = setup();
    expect(Object.keys(registry.toJSONSchema().commands)).toEqual([
      'publish',
      'publish/preview',
      'status',
      'workflow/list',
      'resource/list',
      'connector/list',
      'secret/list',
      'resource/analyze',
      'workflow/enable',
      'workflow/disable',
      'resource/enable',
      'resource/disable',
      'connector/enable',
      'connector/disable',
      'workflow/create',
      'resource/create',
      'connector/create',
      'secret/create',
      'secret/set',
    ]);
    const previewOptions = { changed: true, paths: ['@frames/**'] };
    expect(await registry.run('publish/preview', 'json', previewOptions, context)).toMatchObject(
      PREVIEW,
    );
    expect(publish).not.toHaveBeenCalled();
    expect(preview).toHaveBeenCalledWith(previewOptions, lifetime.signal);
    const publishOptions = { message: 'Update', bump_required_version: true };
    expect(await registry.runRequest({ publish: publishOptions }, 'json', context)).toMatchObject(
      report('published'),
    );
    // The plan grants every approval; the publication sends only those the plan needs.
    expect(publish.mock.calls).toEqual([
      [
        {
          message: 'Update',
          validate: true,
          adopt_tables: true,
          bump_required_version: true,
          dry_run: true,
        },
        lifetime.signal,
      ],
      [
        { message: 'Update', validate: true, adopt_tables: false, bump_required_version: false },
        lifetime.signal,
      ],
    ]);
  });
  it.each([
    ['publish', { changed: true }],
    ['publish/preview', { dry_run: false }],
  ])('rejects unknown options before %s reaches the server', async (name, options) => {
    const { registry, context } = setup();
    await expect(registry.runRequest({ [name]: options }, 'json', context)).rejects.toBeInstanceOf(
      CommandRequestError,
    );
    expect(publish).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });
  it.each(['invalid', 'conflicted', 'unchanged'] as const)(
    'preserves the %s result',
    async (outcome) => {
      const { registry, context } = setup();
      const result = report(outcome);
      publish.mockResolvedValue(result);
      expect(await registry.run('publish', 'json', {}, context)).toEqual(result);
    },
  );
  it('keeps authentication failures actionable and preserves the cause', async () => {
    const { registry, context } = setup();
    const error = new ResponseError('Sign in required', { code: 'unauthorized', statusCode: 401 });
    publish.mockRejectedValue(error);
    await expect(registry.run('publish', 'json', {}, context)).rejects.toMatchObject({
      name: CommandFailedError.name,
      message: error.message,
      cause: error,
    });
  });
  it('does not retry transport failures or hide an uncertain publication outcome', async () => {
    const { registry, context } = setup();
    const error = new TypeError('Connection lost');
    publish.mockRejectedValue(error);
    await expect(registry.run('publish', 'json', {}, context)).rejects.toBe(error);
    expect(publish).toHaveBeenCalledOnce();
  });
  it('does not send an already-cancelled command', async () => {
    const { registry, context } = setup();
    lifetime.abort();
    await expect(registry.run('publish', 'json', {}, context)).rejects.toBe(lifetime.signal.reason);
    expect(publish).not.toHaveBeenCalled();
  });
  it('preserves the caller cancellation reason during publication', async () => {
    const { registry, context } = setup();
    const reason = new Error('Caller stopped');
    publish.mockImplementation(async (_options, signal) => {
      lifetime.abort(reason);
      signal.throwIfAborted();
      return report('published');
    });
    await expect(registry.run('publish', 'json', {}, context)).rejects.toBe(reason);
  });
});

describe('browser workspace commands', () => {
  let lifetime: AbortController;
  beforeEach(() => {
    lifetime = new AbortController();
  });
  afterEach(() => {
    lifetime.abort();
    vi.unstubAllGlobals();
  });
  async function setup() {
    const fixture = await createFrameFixture({
      '@frames/alerts.workflows.json': {
        workflows: {
          slow: {
            title: 'Slow requests',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] },
          },
        },
      },
    });
    const logs: string[] = [];
    const store = fixture.store();
    return {
      logs,
      fixture,
      registry: createBrowserCommandRegistry(createClient<APISpec>(ky.create()), {
        publish: vi.fn(),
        preview: vi.fn(),
        status: vi.fn(),
        validate: vi.fn(),
        test: vi.fn(),
      }),
      context: {
        signal: lifetime.signal,
        host: {
          frameStore: store,
          revision: () => PINNED,
          credentials: statusCredentialClient(async () => []),
          workspace: async () => ({ store, directory: fixture.directory }),
        },
        emit: () => {},
        io: createNonInteractiveCommandIO(
          {
            ...SILENT_COMMAND_OUTPUT,
            log: (_level, message) => logs.push(message),
          },
          lifetime.signal,
        ),
      },
    };
  }

  it('lists the workspace store without a revision or at the pinned revision', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { registry, context, logs } = await setup();
    const outcome = await registry.run('workflow/list', 'json', {}, context);
    const pinned = await registry.run('workflow/list', 'json', { revision: PINNED }, context);
    expect({
      refs: outcome.entries.map((entry) => entry.Ref),
      logs,
      pinned: pinned.entries.map((entry) => entry.Ref),
      fetched: fetch.mock.calls.length,
    }).toEqual({
      refs: ['@frames/alerts.workflows.json#slow'],
      logs: [
        'enabled  @frames/alerts.workflows.json#slow  Slow requests',
        'enabled  @frames/alerts.workflows.json#slow  Slow requests',
      ],
      pinned: ['@frames/alerts.workflows.json#slow'],
      fetched: 0,
    });
  });

  it('runs on the server for another revision', async () => {
    const requests: unknown[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return eventStreamResponse([
        { outcome: { json: { entries: [], errors: [] } } },
      ] satisfies CommandEventDTO[]);
    });
    const { registry, context } = await setup();
    const revision = 'latest' as const;
    await registry.run('workflow/list', 'json', { revision }, context);
    expect(requests).toEqual([
      {
        path: '/internal/commands/workflow/list',
        body: { result_format: 'json', args: { revision } },
      },
    ]);
  });

  it('lists secrets from the workspace store with its credential statuses', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { registry, context } = await setup();
    const store = (
      await createFrameFixture({
        '@frames/slack.secret.json': { source: { managed: { revision: 'r2' } } },
      })
    ).store({
      credentials: statusCredentialClient(async (references) => references.map(() => 'available')),
    });
    const outcome = await registry.run(
      'secret/list',
      'json',
      {},
      { ...context, host: { ...context.host, frameStore: store } },
    );
    expect({
      statuses: outcome.entries.map((entry) => entry.Status),
      fetched: fetch.mock.calls.length,
    }).toEqual({ statuses: ['available'], fetched: 0 });
  });

  it('disables a workflow in the workspace directory at the pinned revision', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { registry, context, fixture } = await setup();
    const ref = '@frames/alerts.workflows.json#slow';
    const result = await registry.run(
      'workflow/disable',
      'json',
      { ref, revision: PINNED },
      context,
    );
    expect({
      result,
      disabled: (await fixture.read('@frames/alerts.workflows.json'))?.includes('"enabled":false'),
      fetched: fetch.mock.calls.length,
    }).toEqual({
      result: {
        path: '@frames/alerts.workflows.json',
        pointer: '/workflows/slow/enabled',
        changed: true,
        applies: 'on_publish',
      },
      disabled: true,
      fetched: 0,
    });
  });

  it('enables on the server for another revision', async () => {
    const requests: unknown[] = [];
    const result = {
      path: '@frames/alerts.workflows.json',
      pointer: '/workflows/slow/enabled',
      changed: true,
      applies: 'on_publish',
    };
    vi.stubGlobal('fetch', async (request: Request) => {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return eventStreamResponse([{ outcome: { json: result } }] satisfies CommandEventDTO[]);
    });
    const { registry, context } = await setup();
    const args = { ref: '@frames/alerts.workflows.json#slow', revision: 'latest' as const };
    expect({
      requests,
      result: await registry.run('workflow/enable', 'json', args, context),
    }).toEqual({
      requests: [
        { path: '/internal/commands/workflow/enable', body: { result_format: 'json', args } },
      ],
      result,
    });
  });
  it('analyzes resources on the server at the pinned revision with the demands and executions of its arguments', async () => {
    const requests: unknown[] = [];
    const result = {
      declarations: [],
      consumers: [],
      not_analyzed: [],
      unbound_placeholder_plans: 0,
      levels_without_view_table: 0,
      totals: { executions: 0, read_rows: 0, read_bytes: 0, server_ms: 0 },
    };
    vi.stubGlobal('fetch', async (request: Request) => {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return eventStreamResponse([{ outcome: { json: result } }] satisfies CommandEventDTO[]);
    });
    const { registry, context } = await setup();
    const args = { demands: [], executions: [], include_disabled: false };
    expect({
      result: await registry.run('resource/analyze', 'json', args, context),
      requests,
    }).toEqual({
      result,
      requests: [
        {
          path: '/internal/commands/resource/analyze',
          body: { result_format: 'json', args: { ...args, revision: PINNED } },
        },
      ],
    });
  });

  it('requests the fact table of resource analyze from the server at the pinned revision', async () => {
    const requests: unknown[] = [];
    const table = resourceAnalysisTable({
      declarations: [
        {
          ref: '@frames/a.resources.json#a',
          kind: 'column',
          enabled: false,
          source: 'file',
          answered: [],
          answered_totals: { executions: 0, read_rows: 0, read_bytes: 0, server_ms: 0 },
          skipped: [],
        },
      ],
      consumers: [],
      not_analyzed: [],
      unbound_placeholder_plans: 0,
      levels_without_view_table: 0,
      totals: { executions: 0, read_rows: 0, read_bytes: 0, server_ms: 0 },
    });
    vi.stubGlobal('fetch', async (request: Request) => {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return eventStreamResponse([
        { outcome: { arrow: uint8ArrayToBase64(tableToIPCBytes(table)) } },
      ] satisfies CommandEventDTO[]);
    });
    const { registry, context } = await setup();
    const args = { demands: [], executions: [] };
    const result = await registry.run('resource/analyze', 'arrow', args, context);
    expect({ rows: result.toRecords(), requests }).toEqual({
      rows: table.toRecords(),
      requests: [
        {
          path: '/internal/commands/resource/analyze',
          body: { result_format: 'arrow', args: { ...args, revision: PINNED } },
        },
      ],
    });
  });
});
