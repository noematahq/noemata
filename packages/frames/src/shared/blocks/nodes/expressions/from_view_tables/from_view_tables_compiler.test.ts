import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import {
  derivedViewTableOf,
  viewOfTables,
  viewTableOf,
} from '../../../../testing/view_fixtures.ts';
import type { ScalarFixture } from '../../../../testing/view_fixtures.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { textsOf } from '../../testing/snapshot_texts.ts';

const logs = viewTableOf('logs', {
  table: 'otel_logs',
  timestamp: q.cached.syntax.expression('Timestamp'),
  scalars: new Map<string, ScalarFixture>([
    ['TraceId', { expression: 'TraceId', title: 'Trace ID' }],
  ]),
});

const errors = derivedViewTableOf('errors', logs, {
  where: q.cached.syntax.expression("SeverityText = 'ERROR'"),
  scalars: new Map(),
});

const hosts = viewTableOf('hosts', {
  table: 'hosts',
  scalars: new Map<string, ScalarFixture>([['Host', { expression: 'Host', title: 'Host' }]]),
});

describe('@expr/from_view_tables', () => {
  test('filters and sorts the tables of the runtime view', async () => {
    const runtime = createMockFrameRuntime({ view: viewOfTables([logs, errors, hosts]) });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/foreach': {
          fragment: {
            from: {
              '@expr/from_view_tables': {
                where: "has(Scalars, 'TraceId')",
                order_by: { by: { Table: 'ASC' } },
              },
            },
            '@block/text': { text: { '@expr/handlebars': '{{row.Table}}' } },
          },
        },
      });
      expect(snapshot.errorCount).toBe(0);
      expect(textsOf(snapshot)).toEqual(['errors', 'logs']);
    } finally {
      engine.dispose();
    }
  });

  test('lists every table without clauses', async () => {
    const runtime = createMockFrameRuntime({ view: viewOfTables([logs, errors, hosts]) });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/foreach': {
          fragment: {
            from: { '@expr/from_view_tables': {} },
            '@block/text': { text: { '@expr/handlebars': '{{row.Table}}' } },
          },
        },
      });
      expect(textsOf(snapshot)).toEqual(['logs', 'errors', 'hosts']);
    } finally {
      engine.dispose();
    }
  });
});
