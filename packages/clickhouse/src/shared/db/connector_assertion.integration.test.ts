import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, assert } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { effectHarness } from '@noemata/frames/shared/effects/testing/effect_harness.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { contextDocument } from '@noemata/frames/shared/templates/template_registry.ts';
import { connectorsDocumentKind } from '@noemata/frames/shared/connectors/connectors_document_kind.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { resolveConnectorEntries } from '@noemata/frames/shared/connectors/resolve_connector_entries.ts';
import {
  createTestConnection,
  createTestDispatch,
  createTestClient,
} from '../testing/test_client.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';

let client: ReturnType<typeof createTestClient>;
const controller = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  controller.abort();
  await client.close();
});

/** The shipped provider templates, read from the pack source. */
function providers(): MergedDocument<'connectors_file_definition'> {
  return MergedDocument.fromText(
    connectorsDocumentKind,
    readFileSync(
      new URL('../../../../integrations/noemata/frames/providers.templates.json', import.meta.url),
      'utf8',
    ),
    { path: '@frames/@noemata/providers.templates.json', cached: testInterning.cached },
  );
}

it('Slack SQL assertion accepts only JSON true and preserves a nullable string error', async () => {
  const document = providers();
  const slack = document.definition.templates?.connectors?.slack_post_message;
  assert(slack && 'partial' in slack && '@expr/pipeline' in slack.partial.template.execute);
  const pipeline = slack.partial.template.execute['@expr/pipeline'];
  assert(Array.isArray(pipeline));
  const step = pipeline[2];
  assert(
    step &&
      '@expr/assert' in step &&
      typeof step['@expr/assert'] !== 'string' &&
      !Array.isArray(step['@expr/assert']),
  );
  const expression = step['@expr/assert'].error;
  const bodies = [
    '{"ok":true}',
    '{"ok":false}',
    '{}',
    '{"ok":null}',
    '{"ok":"true"}',
    '{"ok":1}',
    '[]',
    'null',
  ];
  const response = await client.query({
    query: `SELECT body, ${expression} AS error FROM (SELECT arrayJoin({bodies:Array(String)}) AS body)`,
    query_params: { bodies },
    format: 'JSONEachRow',
    abort_signal: controller.signal,
  });
  expect(await response.json()).toEqual(
    bodies.map((body, index) => ({
      body,
      error: index === 0 ? null : 'Slack rejected the message.',
    })),
  );
});

it.each([true, false])(
  'runs HTTP response SQL through the assertion compiler: ok=%s',
  async (ok) => {
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger: new ServerLoggerProvider().get(),
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
    const document = providers();
    const team = MergedDocument.fromText(
      connectorsDocumentKind,
      JSON.stringify({
        connectors: {
          slack: {
            enabled: true,
            use: {
              ref: '@frames/@noemata/providers.templates.json#slack_post_message',
              params: { credential: { '@expr/secret': '@frames/slack.secret.json' } },
            },
          },
        },
      }),
      { path: '@frames/team.connectors.json', cached: testInterning.cached },
    );
    const { entries, errors } = resolveConnectorEntries(
      team,
      [contextDocument(document.path, document.definition.templates, document)],
      { validate: true },
    );
    expect(errors).toEqual([]);
    let requests = 0;
    const h = effectHarness(
      async () => {
        requests++;
        return new Response(JSON.stringify({ ok }), {
          headers: { 'content-type': 'application/json' },
        });
      },
      engine,
      [contextDocument(document.path, document.definition.templates, document)],
      { resolve: async () => 'test-token' },
      {
        '@frames/slack.secret.json': { source: { managed: { revision: 'r1' } } },
      },
      undefined,
      { '@frames/team.connectors.json#slack': entries[0]!.connector },
    );
    try {
      const result = await h.run([
        { '@expr/from_rows': [{}] },
        {
          '@expr/connect': {
            ref: '@frames/team.connectors.json#slack',
            params: { message: { channel: 'C123', text: 'Test' } },
          },
        },
      ]);
      if (ok) {
        if ('failed' in result) {
          throw result.failed.error;
        }
        expect('completed' in result).toBe(true);
      } else {
        assert('failed' in result);
        expect(String(result.failed.error)).toContain('Slack rejected the message.');
      }
      expect(requests).toBe(1);
    } finally {
      h.controller.abort();
    }
  },
);
