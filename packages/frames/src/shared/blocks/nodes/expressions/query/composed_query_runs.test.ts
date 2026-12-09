import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { Table } from '@noemata/table/table.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import type { FrameStore } from '../../../../store/frame_store.ts';
import { createFrameFixture } from '../../../../testing/frame_fixture.ts';
import { secondRunConstructions } from '../../../../testing/second_build_constructions.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { compileOverView, createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { tableProbe } from '../table_factory_expressions/table_factory_expression_test_util.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';

const VIEW = parameterizedViewOf({
  logs: {
    table: 'otel_logs',
    timestamp: q.cached.syntax.expression('Timestamp'),
    scalars: new Map([['ServiceName', { title: 'Service', expression: 'ServiceName' }]]),
  },
});

/** Reuses one compiled view across runs, matching a workflow's shared view snapshot. */
const COMPILE = compileOverView(VIEW);

/**
 * Renders `document` in a new engine and frame runtime, then returns the SQL
 * statements sent to the engine.
 */
async function render(
  document: MergedDocument<'page_definition'>,
  store: FrameStore | null,
): Promise<string[]> {
  const statements: string[] = [];
  const runtime = createMockFrameRuntime({
    document,
    view: VIEW,
    compileViewQuery: COMPILE,
    hostFrameId: null,
    engine: {
      query: async (query) => {
        statements.push(toFragmentObject(query).sql);
        return Table.fromArrays({});
      },
    },
  });
  const engine = await createTestEngine(
    { '@block/probe': tableProbe({}) },
    undefined,
    undefined,
    runtime,
    {
      ...frameRuntimeResolver(runtime),
      ...(store !== null && { catalogs: store, fileChanges$: store.fileChanges$ }),
    },
  );
  try {
    const error = (await renderAndSettle(engine, document.definition.page as AbstractBlock)).root
      ?.error;
    if (error !== undefined) {
      throw error;
    }
    return statements;
  } finally {
    engine.dispose();
  }
}

/** Creates a page document that probes `result` with a fixed time window. */
function pageDocument(result: object): MergedDocument<'page_definition'> {
  const definition = {
    page: {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 3_600_000 } },
          result,
        },
        block: { '@block/probe': {} },
      },
    },
  };
  return MergedDocument.fromText(pageDocumentKind, JSON.stringify(definition), {
    path: '@frames/composed.page.json',
    cached: testInterning.cached,
  });
}

describe('a composed query rendered again in a new hook scope', () => {
  test('a grouping set over a document-authored body', async () => {
    const document = pageDocument({
      '@expr/grouping_set': {
        from: {
          '@expr/from_rows': [
            { grouping: 'by_service', ServiceName: 'a', runs: 2 },
            { grouping: 'by_service', ServiceName: 'b', runs: 3 },
            { grouping: 'totals', ServiceName: '', runs: 5 },
          ],
        },
        set: 'by_service',
        select: ['ServiceName', { as: { runs: 'sum(runs)' } }],
        group_by: ['ServiceName'],
        order_by: { by: { ServiceName: 'asc' } },
      },
    });
    const statements: string[][] = [];
    const lines = await secondRunConstructions(async () => {
      statements.push(await render(document, null));
    });
    expect(statements[1]).toEqual([
      "SELECT ServiceName, sum(runs) AS runs FROM (SELECT * FROM __grouping_set WHERE grouping = 'by_service') GROUP BY ServiceName ORDER BY ServiceName ASC",
    ]);
    // Each run compiles the statement again into a new tree. The document-authored body's text leaves keep their parses
    // in place, so a run builds none of its select items or its group-by
    // clause. The compiled statement is an invocation of the template's level
    // template with the compiled nested level as a level slot's value, and
    // no context in the root's context slot; the nested level is an
    // invocation of it with the marker in its context slot.
    // The view instance and the page instance are the mock runtime's.
    expect(lines).toEqual([
      'invocation uncached constructions=3 distinct=3',
      'page_instance uncached constructions=1 distinct=0',
      'view_instance uncached constructions=1 distinct=1',
      'view_invocation uncached constructions=1 distinct=1',
    ]);
  });

  test('a catalog query', async () => {
    const store = (
      await createFrameFixture({
        '@frames/index.frame.json': { view: { tables: {} } },
        '@frames/a.workflows.json': {
          workflows: {
            first: {
              title: 'First',
              enabled: true,
              schedule: { every: '5m' },
              execute: { threshold: { from: 'logs', value: 'count()' } },
            },
            second: {
              title: 'Second',
              enabled: false,
              schedule: { every: '5m' },
              execute: { threshold: { from: 'logs', value: 'count()' } },
            },
          },
        },
      })
    ).store();
    const document = pageDocument({
      '@expr/from_workflows': { where: 'Enabled', order_by: { by: { Name: 'asc' } }, limit: 5 },
    });
    const statements: string[][] = [];
    const lines = await secondRunConstructions(async () => {
      statements.push(await render(document, store));
    });
    expect(statements[1]).toEqual([]);
    expect(lines).toEqual([
      'page_instance uncached constructions=1 distinct=0',
      'view_instance uncached constructions=1 distinct=1',
      'view_invocation uncached constructions=1 distinct=1',
    ]);
  });

  test('a paired query step', async () => {
    const document = pageDocument({
      '@expr/paired_query': {
        from: 'logs',
        select: { requests: 'count()' },
        where: "ServiceName = 'checkout'",
        resolution: 'none',
      },
    });
    const statements: string[][] = [];
    const lines = await secondRunConstructions(async () => {
      statements.push(await render(document, null));
    });
    expect(statements[1]).toEqual([
      "WITH logs AS (SELECT Timestamp, ServiceName AS ServiceName FROM otel_logs WHERE Timestamp >= fromUnixTimestamp64Milli({qp0:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp1:Int64})) SELECT * FROM (SELECT count() AS requests FROM logs WHERE ServiceName = 'checkout')",
    ]);
    expect(lines).toEqual([
      'select uncached constructions=2 distinct=2',
      'cte uncached constructions=1 distinct=1',
      'page_instance uncached constructions=1 distinct=0',
      'view_instance uncached constructions=1 distinct=1',
      'view_invocation uncached constructions=1 distinct=1',
    ]);
  });
});
