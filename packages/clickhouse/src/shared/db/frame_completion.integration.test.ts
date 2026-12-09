import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { findNodeAtOffset, getNodePath, getNodeValue, parseTree } from 'jsonc-parser';
import { parseCursorMarker } from '@noemata/db/sql_completion/cursor_marker.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import { nearestQueryTable } from '@noemata/frames/shared/db/query_text_completion.ts';
import { queryTextKindAtPath } from '@noemata/frames/shared/db/query_text_kind.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const testLogger = new ServerLoggerProvider().get();

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const noopResolver = async (name: string) => {
  throw new Error(`Unexpected frame lookup: ${name}`);
};

/**
 * Locate the query-text position at the single `‸` marker in a block JSON string
 * and complete it against `ac` — the same path the editor's completion provider
 * + the notebook block source take, but driven by a cursor marker. Returns the
 * suggestions as `kind:label` strings, or `null` when the position is not a
 * query-text field.
 */
async function completeAt(
  ac: DBViewMetadata,
  markedJson: string,
  contextKeys?: string[],
): Promise<string[] | null> {
  const { sql: json, position } = parseCursorMarker(markedJson);
  const root = parseTree(json);
  if (!root) {
    throw new Error(`unparseable JSON: ${json}`);
  }
  const node = findNodeAtOffset(root, position, true);
  if (!node || node.type !== 'string') {
    throw new Error(`marker is not inside a string value: ${markedJson}`);
  }
  const contentStart = node.offset + 1;
  const path = getNodePath(node);
  const value = getNodeValue(root);

  const kind = queryTextKindAtPath(blockSchema, path, value);
  if (kind === undefined) {
    return null;
  }
  const table = kind === 'table' ? undefined : nearestQueryTable(value, path);
  const result = await ac.complete({
    kind,
    input: json.slice(contentStart, node.offset + node.length - 1),
    cursor: position - contentStart,
    tables: table ? [table] : undefined,
    contextKeys,
    signal: AbortSignal.timeout(5000),
  });
  return result.suggestions.map((s) => `${s.kind}:${s.label}`);
}

describe('frame query-text completion (live ClickHouse)', () => {
  let client: ClickHouseClientLike;
  const tablesToCleanup: string[] = [];

  beforeAll(() => {
    client = createTestClient();
  });

  afterEach(async () => {
    for (const table of tablesToCleanup) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    tablesToCleanup.length = 0;
  });

  afterAll(async () => {
    await client.close();
  });

  async function createTable(name: string, schema: string): Promise<string> {
    const fullName = `${name}_${uniqueSuffix()}`;
    tablesToCleanup.push(fullName);
    await client.command({
      query: `CREATE TABLE ${fullName} (${schema}) ENGINE = MergeTree ORDER BY tuple()`,
    });
    return fullName;
  }

  async function autocompleteForView(view: ViewDefinition): Promise<DBViewMetadata> {
    const document = documentFromDefinition(
      frameDocumentKind,
      { view },
      { path: '@frames/test.frame.json' },
    );
    const compiled = await new FrameViews(noopResolver, clickhouseViewDialect).view(document);
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger: testLogger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
    const instance = compiled.parameterize(UNSCOPED);
    return engine.metadata(await engine.discover(unroutedInstance(instance)));
  }

  it("a scalar field completes its `from` table's columns by prefix", async () => {
    const spans = await createTable(
      'spans',
      'Duration UInt64, ServiceName String, StatusCode String',
    );
    const ac = await autocompleteForView({ tables: { [spans]: { table: {} } } });

    const labels = await completeAt(
      ac,
      `{ "@block/waterfall": { "from": ${JSON.stringify(spans)}, "x1": "Ser‸", "x2": "max(Duration)", "y": "ServiceName", "title": "ServiceName" } }`,
    );

    expect(labels).toContain('column:ServiceName');
    expect(labels).not.toContain('column:Duration'); // filtered out by the "Ser" prefix
  });

  it('an empty scalar field offers columns and aggregate functions', async () => {
    const spans = await createTable('spans', 'Duration UInt64, ServiceName String');
    const ac = await autocompleteForView({ tables: { [spans]: { table: {} } } });

    const labels = await completeAt(
      ac,
      `{ "@block/waterfall": { "from": ${JSON.stringify(spans)}, "x1": "‸", "x2": "max(Duration)", "y": "ServiceName", "title": "ServiceName" } }`,
    );

    expect(labels).toContain('column:ServiceName');
    expect(labels).toContain('column:Duration');
    // A scalar position also offers functions/aggregates (unlike a bare column),
    // sourced from the dialect catalog.
    expect(labels?.some((label) => label.startsWith('aggregate:'))).toBe(true);
    expect(labels?.some((label) => label.startsWith('function:'))).toBe(true);
  });

  it('a `from` field offers the view tables', async () => {
    const spans = await createTable('spans', 'Duration UInt64');
    const ac = await autocompleteForView({ tables: { [spans]: { table: {} } } });

    const labels = await completeAt(
      ac,
      `{ "@block/waterfall": { "from": "spans‸", "x1": "Duration", "x2": "Duration", "y": "Duration", "title": "Duration" } }`,
    );

    expect(labels).toContain(`table:${spans}`);
  });

  it("completes against the cell's own nested `@expr/query` `from`, not the view table", async () => {
    const spans = await createTable('spans', 'Duration UInt64, ServiceName String');
    const logs = await createTable('logs', 'Body String, SeverityText String');
    // The autocomplete's view is `spans`; the cell's query reads `logs`.
    const ac = await autocompleteForView({ tables: { [spans]: { table: {} } } });

    const labels = await completeAt(
      ac,
      `{ "@block/stat": { "value": { "@expr/query": { "from": ${JSON.stringify(logs)}, "select": [{ "as": { "Errors": "‸" } }] } } } }`,
    );

    // Scope follows the query's `from` (logs), not the ambient view (spans).
    expect(labels).toContain('column:Body');
    expect(labels).toContain('column:SeverityText');
    expect(labels).not.toContain('column:ServiceName');
  });

  it('a WHERE predicate offers distinct column values after `=`', async () => {
    const spans = await createTable('spans', 'ServiceName String, Duration UInt64');
    await client.insert({
      table: spans,
      values: [
        { ServiceName: 'frontend', Duration: 1 },
        { ServiceName: 'checkout', Duration: 2 },
      ],
      format: 'JSONEachRow',
    });
    const ac = await autocompleteForView({ tables: { [spans]: { table: {} } } });

    const labels = await completeAt(
      ac,
      `{ "@block/stat": { "value": { "@expr/query": { "from": ${JSON.stringify(spans)}, "where": "ServiceName = ‸" } } } }`,
    );

    expect(labels).toContain("value:'frontend'");
    expect(labels).toContain("value:'checkout'");
  });

  it('returns null for a non-query string field', async () => {
    const spans = await createTable('spans', 'Duration UInt64');
    const ac = await autocompleteForView({ tables: { [spans]: { table: {} } } });

    const labels = await completeAt(
      ac,
      `{ "@block/stat": { "title": "Tot‸", "value": { "@expr/query": { "from": ${JSON.stringify(spans)} } } } }`,
    );

    expect(labels).toBeNull();
  });
});
