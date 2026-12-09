import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { createLocalCredentialStores } from '@noemata/deployment/secrets/create_local_credential_stores.ts';
import type { CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';
import { readServerSentEvents } from '@noemata/api-client/server_sent_events.ts';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { BASIC_AUTH, createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';

describe('createAPIServer command routes', () => {
  let clickhouse: StubClickHouse;
  let server: TestAPIServer;
  let port: number;

  beforeAll(async () => {
    clickhouse = await startStubClickHouse();
    // Invalid arguments are logged as errors by the server.
    server = await createTestAPIServer({ clickhouseUrl: clickhouse.url, logLevel: 'fatal' });
    await mkdir(join(server.workspace, '@frames'), { recursive: true });
    await writeFile(
      join(server.workspace, '@frames', 'alerts.workflows.json'),
      JSON.stringify({
        workflows: {
          slow: {
            title: 'Slow requests',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] },
          },
        },
      }),
    );
    for (const [name, revision] of [
      ['slack', 'r2'],
      ['pager', 'r3'],
    ]) {
      await writeFile(
        join(server.workspace, '@frames', `${name}.secret.json`),
        JSON.stringify({ source: { managed: { revision } } }),
      );
    }
    const lifetime = new AbortController();
    const stores = await createLocalCredentialStores(
      { projectDir: server.workspace, deployment: testAppSingleTenantConfig.deployment.name },
      lifetime.signal,
    );
    await stores.shared.create(
      { path: '@frames/slack.secret.json', revision: 'r2' },
      'token',
      lifetime.signal,
    );
    lifetime.abort();
    port = await server.listen();
  });

  afterAll(async () => {
    await server.dispose();
    await clickhouse.close();
  });

  async function post(path: string, body: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { authorization: BASIC_AUTH, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.headers.get('content-type') !== 'text/event-stream' || response.body === null) {
      return { status: response.status, body: await response.json() };
    }
    const events: CommandEventDTO[] = [];
    for await (const event of readServerSentEvents<CommandEventDTO>(response.body)) {
      events.push(event);
    }
    return { status: response.status, events };
  }

  it('lists secrets with the status of their credentials in the local stores', async () => {
    const response = await post('/internal/commands/secret/list', { args: {} });
    expect(response).toMatchObject({
      status: 200,
      events: expect.arrayContaining([
        {
          outcome: {
            json: {
              entries: [
                expect.objectContaining({ Path: '@frames/pager.secret.json', Status: 'missing' }),
                expect.objectContaining({ Path: '@frames/slack.secret.json', Status: 'available' }),
              ],
            },
          },
        },
      ]),
    });
  });

  it('checks declarations in one request, and refuses an invalid revision or path', async () => {
    expect({
      read: await post('/internal/secrets/status', {
        declarations: [
          { path: '@frames/slack.secret.json', source: { managed: { revision: 'r2' } } },
          { path: '@frames/pager.secret.json', source: { managed: { revision: 'r3' } } },
          {
            path: '@frames/github.secret.json',
            source: { env: { name: 'NOEMATA_SECRET_GITHUB' } },
          },
        ],
      }),
      revision: (
        await post('/internal/secrets/status', {
          declarations: [
            { path: '@frames/slack.secret.json', source: { managed: { revision: '../r2' } } },
          ],
        })
      ).status,
      path: (
        await post('/internal/secrets/status', {
          declarations: [{ path: '@frames/token.txt', source: { managed: { revision: 'r2' } } }],
        })
      ).status,
    }).toEqual({
      // The test server does not allow environment secrets.
      read: { status: 200, body: { statuses: ['available', 'missing', 'unavailable'] } },
      revision: 400,
      path: 400,
    });
  });

  it('reports capabilities, and sets and deletes a managed revision without returning its value', async () => {
    const declaration = {
      path: '@frames/fresh.secret.json',
      source: { managed: { revision: 'r1' } },
    };
    const status = async () =>
      (await post('/internal/secrets/status', { declarations: [declaration] })).body;
    const capabilities = await fetch(`http://127.0.0.1:${port}/internal/secrets/capabilities`, {
      headers: { authorization: BASIC_AUTH },
    });
    const set = await post('/internal/secrets/set', { declaration, value: 'fresh-token' });
    const stored = await status();
    const again = await post('/internal/secrets/set', { declaration, value: 'other' });
    const deleted = await post('/internal/secrets/delete', { declaration });
    expect({
      capabilities: await capabilities.json(),
      set,
      stored,
      again: again.status,
      deleted,
      after: await status(),
      leaked: JSON.stringify([set, stored, again, deleted]).includes('fresh-token'),
    }).toEqual({
      // The test server is `fs.local` and does not allow environment secrets.
      capabilities: { managed: { local: 'write', shared: 'write' }, env: 'none' },
      set: { status: 200, body: {} },
      stored: { statuses: ['available'] },
      again: 409,
      deleted: { status: 200, body: {} },
      after: { statuses: ['deleted'] },
      leaked: false,
    });
  });

  it('runs a command over the draft and streams its output and outcome', async () => {
    expect(await post('/internal/commands/workflow/list', { args: {} })).toEqual({
      status: 200,
      events: [
        {
          log: {
            level: 'info',
            message: 'enabled  @frames/alerts.workflows.json#slow  Slow requests',
          },
        },
        {
          outcome: {
            json: {
              entries: [
                expect.objectContaining({
                  Ref: '@frames/alerts.workflows.json#slow',
                  Enabled: true,
                  Title: 'Slow requests',
                  Error: null,
                }),
              ],
            },
          },
        },
      ],
    });
  });

  it('reads the revision that the command arguments select', async () => {
    expect(
      await post('/internal/commands/connector/list', { args: { revision: 'latest' } }),
    ).toEqual({
      status: 200,
      events: [
        {
          outcome: { json: { entries: [] } },
        },
      ],
    });
  });

  it('refuses arguments that the command does not take and commands that do not exist', async () => {
    expect({
      extra: await post('/internal/commands/workflow/list', { args: { all: true } }),
      unknown: await post('/internal/commands/workflow/remove', { args: {} }),
    }).toEqual({
      extra: { status: 400, body: expect.objectContaining({ code: 'bad_request' }) },
      unknown: { status: 404, body: expect.anything() },
    });
  });
});
