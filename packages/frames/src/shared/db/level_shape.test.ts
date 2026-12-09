import { expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { compileInContext } from '../testing/compile_view.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { emptyViewInstance } from '../view/model/view_instance_node.ts';
import { rootLevelValues } from './compile_reads.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LevelFilters } from './level_filters.ts';
import { LevelShape, ROOT_LITERALS, ROOT_PLACEHOLDERS } from './level_shape.ts';

test('a compile on a route without a view stores no context filter in the process table', () => {
  const view = emptyViewInstance(TEST_NODE_HOST).lowered;
  const statement = q.uncached.syntax.statement('SELECT 1 AS level_shape_probe');
  const compile = (filter: string): string =>
    compileInContext(statement, view, { filters: [{ expression: filter }] }).sql;
  // The first compile creates the module constants that compile code builds on first use.
  compile("level_shape_service = 'a'");
  const size = q.cached.layer.size;

  const compiled = [compile("level_shape_service = 'b'"), compile("level_shape_region = 'c'")];

  expect({ compiled: compiled.length, stored: q.cached.layer.size - size }).toEqual({
    compiled: 2,
    stored: 0,
  });
});

test('a level without filters or suffix has the constant shape of its kind, which names its root values', () => {
  const hour = { start: 1000, end: 1000 + 60 * 60 * 1000 };
  const contexts: Record<string, readonly [DBQueryContext, DBQueryContext]> = {
    unbounded: [{}, { values: { service: 'a' } }],
    bounded: [{ timerange: hour }, { timerange: { start: 0, end: 5000 } }],
    bucketed: [
      { timerange: hour, resolution: 'low', interval: { value: 5, unit: 'minutes' } },
      { timerange: hour, resolution: 'high', interval: { value: 1, unit: 'minutes' } },
    ],
  };
  const describeKind = ([first, second]: readonly [DBQueryContext, DBQueryContext]) => {
    const shape = LevelShape.of(first, LevelFilters.none, ROOT_PLACEHOLDERS);
    return {
      shared: LevelShape.of(second, LevelFilters.none, ROOT_PLACEHOLDERS) === shape,
      literals: LevelShape.of(first, LevelFilters.none, ROOT_LITERALS) === shape,
      rootValues: [...shape.rootValues].sort(),
      bound: Object.keys(rootLevelValues(first)).sort(),
    };
  };
  const window = [
    '_time_end',
    '_time_grain',
    '_time_range',
    '_time_start',
    '_window_end',
    '_window_start',
  ];
  const bucketed = [
    '_time_bucket_count',
    '_time_end',
    '_time_grain',
    '_time_interval',
    '_time_range',
    '_time_start',
    '_window_end',
    '_window_start',
  ];
  expect(
    Object.fromEntries(Object.entries(contexts).map(([kind, pair]) => [kind, describeKind(pair)])),
  ).toEqual({
    unbounded: {
      shared: true,
      literals: false,
      rootValues: ['_time_end', '_time_start'],
      bound: ['_time_end', '_time_start'],
    },
    bounded: { shared: true, literals: false, rootValues: window, bound: window },
    bucketed: { shared: true, literals: false, rootValues: bucketed, bound: bucketed },
  });
});
