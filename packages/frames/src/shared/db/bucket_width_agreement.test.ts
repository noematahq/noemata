import { describe, expect, test } from 'vitest';
import type { QueryRenderContext } from '@noemata/sql/query_node.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { timeContextFrom } from '../time/time_context_from.ts';
import { buildView, tableBinding } from '../testing/view_fixtures.ts';
import { rootSpec } from '../testing/compile_view.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { TIME_BUCKET, TIME_GRAIN, TIME_INTERVAL } from './frame_runtime.ts';
import { TIME_BUCKET_COUNT } from './level_shape.ts';

/** The `INTERVAL <count> UNIT` a rendered bucket expression groups by. */
function bucketInterval(sql: string): string {
  return sql.match(/INTERVAL \S+ [A-Z]+/)?.[0] ?? `no INTERVAL in: ${sql}`;
}

/** An expression node as SQL text. */
function sql(node: Parameters<typeof testDialect.render>[0] | undefined): string | undefined {
  return node === undefined ? undefined : testDialect.render(node).sql;
}

/**
 * The bucket width is derived once, where the query is compiled
 * (`lowerQueryExpression`), and every site that buckets rows or measures a bucket
 * reads it off the context: the `_time_interval` / `_time_grain` literals a rate
 * divides by, the `toStartOfInterval` the query groups by, and the
 * `TimeContext` the client draws from.
 *
 * Both failures of that threading are silent: a width that reached
 * `_time_grain` but not the bucket scales every rate by a constant, and one that
 * reached the bucket but not the client grid leaves a chart drawing buckets the
 * SQL never emitted. Both read as plausible data. The width used here is
 * therefore one no derivation would produce for this window, so a site
 * computing its own disagrees visibly.
 */
describe('every site buckets on the width the context carries', () => {
  const INTERVAL = { value: 7, unit: 'minutes' } as const;
  const context: DBQueryContext & QueryRenderContext = {
    timerange: { start: 0, end: 12 * 60 * 60 * 1000 },
    resolution: 'high',
    interval: INTERVAL,
  };
  const expectedMs = `${intervalToMs(INTERVAL)}`;
  const expectedInterval = 'INTERVAL {_time_bucket_count:UInt32} MINUTE';

  test('the injected scalars, the bucket, and the stamped time context all use it', () => {
    const spec = rootSpec(
      buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } }),
      context,
      testDialect,
    );

    expect({
      timeIntervalBinding: String(spec.parameters[TIME_INTERVAL]),
      timeGrainBinding: String(spec.parameters[TIME_GRAIN]),
      bucketCount: spec.parameters[TIME_BUCKET_COUNT],
      tableBucket: bucketInterval(sql(spec.tables.get('t')!.scalars.get(TIME_BUCKET)!.body)!),
      stampedGrid: timeContextFrom(context, { bucketColumn: TIME_BUCKET })?.buckets?.interval,
    }).toEqual({
      timeIntervalBinding: expectedMs,
      timeGrainBinding: expectedMs,
      bucketCount: INTERVAL.value,
      tableBucket: expectedInterval,
      stampedGrid: INTERVAL,
    });
  });
});
