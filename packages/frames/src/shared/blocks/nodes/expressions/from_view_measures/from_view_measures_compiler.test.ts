import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { testMeasure } from '../../../../testing/test_measure.ts';
import {
  derivedViewTableOf,
  scalarNodesOf,
  viewOfTables,
  viewTableOf,
  type ScalarFixture,
  type TableFixture,
} from '../../../../testing/view_fixtures.ts';
import {
  ParameterizedViewRelationNode,
  ParameterizedViewNode,
} from '../../../../view/model/parameterized_view_node.ts';
import { UNSCOPED } from '../../../../view/model/view_scope.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { textsOf } from '../../testing/snapshot_texts.ts';
import { measuresTable } from './measures_table.ts';

const METRICS: TableFixture = {
  table: 'otel_metrics_sum',
  timestamp: q.cached.syntax.expression('TimeUnix'),
  timeseries: {
    identity: [q.cached.syntax.expression('ServiceName'), q.cached.syntax.expression('Attributes')],
  },
  scalars: new Map<string, ScalarFixture>([
    ['ServiceName', { expression: 'ServiceName', title: 'Service' }],
    [
      'Requests',
      {
        measure: testMeasure({ counter: { value: 'Value', temporality: 'cumulative' } }),
        title: 'HTTP requests',
        format: 'number',
      },
    ],
    ['RequestRate', { measure: testMeasure({ rate: { of: 'Requests' } }), title: 'RequestRate' }],
    [
      'Latency',
      {
        measure: testMeasure({
          distribution: {
            buckets: 'BucketCounts',
            bounds: 'ExplicitBounds',
            temporality: 'cumulative',
          },
        }),
        title: 'Latency',
        format: { currency: 'EUR' },
      },
    ],
  ]),
};

const EVENTS: TableFixture = {
  table: 'otel_logs',
  timestamp: q.cached.syntax.expression('Timestamp'),
  scalars: new Map<string, ScalarFixture>([
    [
      'Errors',
      {
        measure: testMeasure({ counter: { value: '1', temporality: 'delta' } }),
        title: 'Errors',
      },
    ],
  ]),
};

/**
 * A view over {@link METRICS} and {@link EVENTS} whose lowered `metrics`
 * table has no `Latency` scalar, as lowering leaves a distribution.
 */
function loweredView(): ParameterizedViewNode {
  const lowered = new Map(METRICS.scalars);
  lowered.delete('Latency');
  const metrics = ParameterizedViewRelationNode.over(
    'metrics',
    viewTableOf('metrics', METRICS),
    UNSCOPED,
  ).withScalars(scalarNodesOf(lowered));
  const logs = ParameterizedViewRelationNode.over(
    'logs',
    viewTableOf('logs', EVENTS),
    UNSCOPED,
  ).withScalars(scalarNodesOf(EVENTS.scalars));
  return new ParameterizedViewNode(
    new Map<string, ParameterizedViewRelationNode>([
      ['metrics', metrics],
      ['logs', logs],
    ]),
    new Map(),
    new Map(),
    UNSCOPED,
    null,
  );
}

describe('measuresTable', () => {
  test('lists each measure with its table, presentation, kind, identity, and readability', () => {
    expect(measuresTable(loweredView(), testDialect).toRecords()).toEqual([
      {
        Table: 'metrics',
        DeclaredIn: 'metrics',
        Name: 'Requests',
        Title: 'HTTP requests',
        Kind: 'counter',
        Format: 'number',
        Identity: ['ServiceName', 'Attributes'],
        Readable: true,
      },
      {
        Table: 'metrics',
        DeclaredIn: 'metrics',
        Name: 'RequestRate',
        Title: 'RequestRate',
        Kind: 'rate',
        Format: null,
        Identity: ['ServiceName', 'Attributes'],
        Readable: true,
      },
      {
        Table: 'metrics',
        DeclaredIn: 'metrics',
        Name: 'Latency',
        Title: 'Latency',
        Kind: 'distribution',
        Format: { currency: 'EUR' },
        Identity: ['ServiceName', 'Attributes'],
        Readable: false,
      },
      {
        Table: 'logs',
        DeclaredIn: 'logs',
        Name: 'Errors',
        Title: 'Errors',
        Kind: 'counter',
        Format: null,
        Identity: [],
        Readable: true,
      },
    ]);
  });
});

describe('measuresTable DeclaredIn', () => {
  const SLOW = new Map<string, ScalarFixture>([
    [
      'SlowErrors',
      {
        measure: testMeasure({ counter: { value: '1', temporality: 'delta' } }),
        title: 'Slow errors',
      },
    ],
  ]);

  function declaredIn(view: ParameterizedViewNode): Record<string, unknown> {
    return Object.fromEntries(
      measuresTable(view, testDialect)
        .toRecords()
        .map((row) => [`${String(row['Table'])}.${String(row['Name'])}`, row['DeclaredIn']]),
    );
  }

  const logs = viewTableOf('logs', EVENTS);
  const slow = derivedViewTableOf('slow', logs, {
    where: q.cached.syntax.expression('Duration > 1000'),
    scalars: SLOW,
  });
  const slowest = derivedViewTableOf('slowest', slow, {
    where: q.cached.syntax.expression('Duration > 10000'),
    scalars: new Map(),
  });

  test('returns the farthest exposed table that defines each measure', () => {
    expect(declaredIn(viewOfTables([logs, slow, slowest]))).toEqual({
      'logs.Errors': 'logs',
      'slow.Errors': 'logs',
      'slow.SlowErrors': 'slow',
      'slowest.Errors': 'logs',
      'slowest.SlowErrors': 'slow',
    });
  });

  test('returns the nearest exposed ancestor when the defining table is omitted', () => {
    expect(declaredIn(viewOfTables([slow, slowest]))).toEqual({
      'slow.Errors': 'slow',
      'slow.SlowErrors': 'slow',
      'slowest.Errors': 'slow',
      'slowest.SlowErrors': 'slow',
    });
  });
});

describe('@expr/from_view_measures', () => {
  test('filters and sorts the measures of the runtime view', async () => {
    const runtime = createMockFrameRuntime({ view: loweredView() });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/foreach': {
          fragment: {
            from: {
              '@expr/from_view_measures': { where: 'Readable', order_by: { by: { Name: 'ASC' } } },
            },
            '@block/text': { text: { '@expr/handlebars': '{{row.Table}}.{{row.Name}}' } },
          },
        },
      });
      expect(snapshot.errorCount).toBe(0);
      expect(textsOf(snapshot)).toEqual(['logs.Errors', 'metrics.RequestRate', 'metrics.Requests']);
    } finally {
      engine.dispose();
    }
  });

  test('lists every measure without clauses', async () => {
    const runtime = createMockFrameRuntime({ view: loweredView() });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/foreach': {
          fragment: {
            from: { '@expr/from_view_measures': {} },
            '@block/text': { text: { '@expr/handlebars': '{{row.Name}}' } },
          },
        },
      });
      expect(textsOf(snapshot)).toEqual(['Requests', 'RequestRate', 'Latency', 'Errors']);
    } finally {
      engine.dispose();
    }
  });
});
