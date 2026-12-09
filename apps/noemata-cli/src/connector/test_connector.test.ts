import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import {
  createHTTPService,
  createPreviewHTTPService,
  type HTTPPreview,
} from '@noemata/frames/shared/effects/http_service.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import type { CredentialCheck } from '../secret/credential_check.ts';
import {
  assertCredentialsAvailable,
  testConnector,
  type ConnectorTestOptions,
} from './test_connector.ts';

let dir: string;
let controller: AbortController;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'connector-test-'));
  controller = new AbortController();
  await put(
    '@frames/@noemata/providers.templates.json',
    await readFile(
      new URL(
        '../../../../packages/integrations/noemata/frames/providers.templates.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  await put(
    '@frames/github.secret.json',
    JSON.stringify({ source: { managed: { revision: 'r1' } } }),
  );
  await put('@frames/team.connectors.json', JSON.stringify(team('@frames/github.secret.json')));
});
afterEach(async () => {
  controller.abort();
  await rm(dir, { recursive: true, force: true });
});
async function put(path: string, text: string) {
  await mkdir(join(dir, path, '..'), { recursive: true });
  await writeFile(join(dir, path), text);
}
/** A GitHub and a Slack connector configured over the shipped templates. */
function team(secret: string, extra: Record<string, unknown> = {}) {
  return {
    connectors: {
      github: {
        enabled: true,
        use: {
          ref: '@frames/@noemata/providers.templates.json#github_create_issue',
          params: {
            credential: { '@expr/secret': secret },
            owner: 'noematahq',
            repo: 'sandbox',
          },
        },
      },
      slack: {
        enabled: true,
        use: {
          ref: '@frames/@noemata/providers.templates.json#slack_post_message',
          params: { credential: { '@expr/secret': secret } },
        },
      },
      ...extra,
    },
  };
}
function options(
  statuses: CredentialClient['statuses'] = async (declarations) =>
    declarations.map(() => 'available'),
  onCredentials: ConnectorTestOptions['onCredentials'] = () => {},
): Omit<ConnectorTestOptions, 'http'> {
  return {
    dir,
    signal: controller.signal,
    db: createMockDBEngine(),
    ref: '@frames/team.connectors.json#github',
    input: { issue: { title: 'Test issue' } },
    credentials: statusCredentialClient(statuses),
    onCredentials,
  };
}

it('invokes the configured GitHub connector with a pinned secret and constructed URL', async () => {
  const resolve = vi.fn(async () => 'test-token');
  const requests: unknown[] = [];
  const http = createHTTPService(
    async (request) => {
      requests.push({
        url: request.url,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: JSON.parse(request.body!),
      });
      return new Response('{"number":1}', { status: 201 });
    },
    { resolve },
  );
  expect(await testConnector({ ...options(), http })).toBe('completed');
  expect(requests).toEqual([
    {
      url: 'https://api.github.com/repos/noematahq/sandbox/issues',
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: 'Bearer test-token',
        'content-type': 'application/json',
        'user-agent': 'Noemata',
        'x-github-api-version': '2026-03-10',
      },
      body: { title: 'Test issue' },
    },
  ]);
  expect(resolve.mock.calls).toHaveLength(1);
});

it('previews Slack without credentials or evaluating its response assertion', async () => {
  const requests: HTTPPreview[] = [];
  const result = await testConnector({
    ...options(),
    ref: '@frames/team.connectors.json#slack',
    input: { message: { channel: 'C123', text: 'Private message' } },
    http: createPreviewHTTPService((request) => requests.push(request)),
  });
  expect({ result, requests: requests.map(({ runId: _runId, ...request }) => request) }).toEqual({
    result: 'previewed',
    requests: [
      {
        method: 'POST',
        origin: 'https://slack.com',
        headerNames: ['content-type'],
        bodyBytes: 43,
        authentication: { scheme: 'bearer', secret: '@frames/github.secret.json' },
        stepIndex: 1,
      },
    ],
  });
});

it('blocks a shared connector that reads a local secret before transport or credential reads', async () => {
  await put(
    '@frames/.local/token.secret.json',
    JSON.stringify({ source: { managed: { revision: 'r1' } } }),
  );
  await put(
    '@frames/team.connectors.json',
    JSON.stringify(team('@frames/.local/token.secret.json')),
  );
  const send = vi.fn(async () => new Response('{}'));
  const resolve = vi.fn(async () => 'private');
  await expect(
    testConnector({ ...options(), http: createHTTPService(send, { resolve }) }),
  ).rejects.toThrow('shared connectors cannot access local secrets');
  expect([send.mock.calls, resolve.mock.calls]).toEqual([[], []]);
});

it('allows a local connector to use a local secret', async () => {
  await put(
    '@frames/.local/token.secret.json',
    JSON.stringify({ source: { managed: { revision: 'r1' } } }),
  );
  await put('@frames/.local/mine.connectors.json', JSON.stringify(team('./token.secret.json')));
  expect(
    await testConnector({
      ...options(),
      ref: '@frames/.local/mine.connectors.json#github',
      http: createHTTPService(async () => new Response('{}', { status: 201 }), {
        resolve: async () => 'token',
      }),
    }),
  ).toBe('completed');
});

it('fails a rejected request without exposing the provider response', async () => {
  await expect(
    testConnector({
      ...options(),
      http: createHTTPService(async () => new Response('sensitive response', { status: 401 }), {
        resolve: async () => 'token',
      }),
    }),
  ).rejects.toThrow('HTTP status: 401');
});

it('rejects input the connector does not declare before making a request', async () => {
  const send = vi.fn(async () => new Response('{}'));
  await expect(
    testConnector({
      ...options(),
      input: { issue: { title: 'x' }, owner: '../escape' },
      http: createHTTPService(send, { resolve: async () => 'token' }),
    }),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it('rejects a disabled connector and a template ref', async () => {
  await put(
    '@frames/team.connectors.json',
    JSON.stringify(
      team('@frames/github.secret.json', { off: { enabled: false, execute: { '@expr/log': {} } } }),
    ),
  );
  const send = vi.fn(async () => new Response('{}'));
  const http = createHTTPService(send, { resolve: async () => 'token' });
  await expect(
    testConnector({ ...options(), ref: '@frames/team.connectors.json#off', input: {}, http }),
  ).rejects.toThrow('Cannot resolve the connector and its dependencies.');
  await expect(
    testConnector({
      ...options(),
      ref: '@frames/@noemata/providers.templates.json#/connector/github_create_issue',
      http,
    }),
  ).rejects.toThrow('Use a full @frames/path.connectors.json#name reference.');
  expect(send).not.toHaveBeenCalled();
});

it('cancels an in-flight request with the command lifetime', async () => {
  const send = vi.fn(async (_request, signal: AbortSignal) => {
    controller.abort();
    signal.throwIfAborted();
    return new Response('{}');
  });
  await expect(
    testConnector({
      ...options(),
      http: createHTTPService(send, { resolve: async () => 'token' }),
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(send).toHaveBeenCalledOnce();
});

it.each(['missing', 'deleted'] as const)(
  'reports a %s credential before any request, and stops when the caller asserts availability',
  async (status) => {
    const send = vi.fn(async () => new Response('{}'));
    const checks: CredentialCheck[] = [];
    await expect(
      testConnector({
        ...options(
          async (declarations) => declarations.map(() => status),
          (reported) => {
            checks.push(...reported);
            assertCredentialsAvailable(reported);
          },
        ),
        http: createHTTPService(send, { resolve: async () => 'token' }),
      }),
    ).rejects.toThrow(
      `Cannot test the connector. @frames/github.secret.json: revision "r1" is ${status}; import a credential with noemata secret set.`,
    );
    expect({ checks, sent: send.mock.calls.length }).toEqual({
      checks: [
        {
          declaration: {
            path: '@frames/github.secret.json',
            source: { managed: { revision: 'r1' } },
          },
          line: `@frames/github.secret.json (shared), revision r1: ${status}.`,
          status,
        },
      ],
      sent: 0,
    });
  },
);

it('accepts available and unavailable credentials', () => {
  expect(() =>
    assertCredentialsAvailable(
      (['available', 'unavailable'] as const).map((status) => ({
        declaration: { path: '@frames/p.secret.json', source: { managed: { revision: 'r1' } } },
        line: '',
        status,
      })),
    ),
  ).not.toThrow();
});

it('refuses to run when the credential stores cannot be read', async () => {
  const send = vi.fn(async () => new Response('{}'));
  await expect(
    testConnector({
      ...options(async () => {
        throw new Error('storage detail');
      }),
      http: createHTTPService(send, { resolve: async () => 'token' }),
    }),
  ).rejects.toThrow('The credential stores could not be checked.');
  expect(send).not.toHaveBeenCalled();
});

it('refuses a connector that starts agent sessions, in a dry run as in a real run', async () => {
  await put(
    '@frames/team.connectors.json',
    JSON.stringify(
      team('@frames/github.secret.json', {
        investigate: {
          enabled: true,
          input: {
            type: 'object',
            properties: { summary: { type: 'string' } },
            required: ['summary'],
            additionalProperties: false,
          },
          execute: {
            '@expr/agent_session': {
              from: { '@expr/from_rows': [{ n: 1 }] },
              claude_code: { prompt: { '@expr/get': 'summary' } },
            },
          },
        },
      }),
    ),
  );
  const send = vi.fn(async () => new Response('{}'));
  const investigate = {
    ...options(),
    ref: '@frames/team.connectors.json#investigate',
    input: { summary: 'Checkout errors rose.' },
  };
  const refusal = (http: ConnectorTestOptions['http']) =>
    testConnector({ ...investigate, http }).catch((error: unknown) =>
      error instanceof Error ? error.message : error,
    );
  const message =
    '@expr/agent_session: This host cannot start agent sessions. Run the workflow on a Noemata server that serves the API and the scheduler in one process.';
  expect({
    run: await refusal(createHTTPService(send, { resolve: async () => 'token' })),
    dryRun: await refusal(createPreviewHTTPService(() => {})),
    requests: send.mock.calls,
  }).toEqual({ run: message, dryRun: message, requests: [] });
});
