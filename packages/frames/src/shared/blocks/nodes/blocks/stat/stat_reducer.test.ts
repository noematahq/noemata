import { beforeAll, describe, expect, test } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { field, int32, struct, timestamp, TimeUnit } from '@uwdata/flechette';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { grainColumn, pairColumn, PAIR_BACKGROUND, PAIR_FOREGROUND } from '@noemata/table/pair.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderAndSettle,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import DataTableExpression from '../../expressions/data_table/data_table_compiler.ts';
import type { MarkWithDataTable } from '../plot/mark_with_data_table.ts';

/** Depth-first search for the first descendant of `type`. */
function findNode(node: SnapshotNode, type: string): SnapshotNode | undefined {
  if (node.type === type) {
    return node;
  }
  const children = node.props?.children;
  // Children are an array, a single node, or a named-slot record (a panel's
  // `{ title, aside, body }`) — flatten all three into one list to walk.
  const list = Array.isArray(children)
    ? children
    : children && typeof children === 'object' && !('type' in children)
      ? Object.values(children)
      : children
        ? [children]
        : [];
  for (const child of list) {
    const found = findNode(child as SnapshotNode, type);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * Extract the marks of the inner `@element/plot` produced by the stat
 * reducer's `@block/plot` child (nested in a fill `@block/box` beside
 * the stat), each serialized into `{ type, options, table }`.
 *
 * A pair series draws twice — the muted background first, the foreground
 * on top — so up to two marks.
 */
function extractMarks(snapshot: { root: SnapshotNode | null }) {
  const root = snapshot.root!;
  expect(root.type).toBe('@element/stack');
  const plot = findNode(root, '@element/plot');
  expect(plot).toBeDefined();
  const marks = plot!.props!.marks as MarkWithDataTable[];
  return marks.map((mark) => {
    const { type, value } = fromExternalVariant(mark.mark);
    // Tests probe variant-specific channels (`x`/`y` etc.); widening
    // lets each assert directly without re-narrowing the union by hand.
    return { type, options: value as Record<string, unknown>, table: mark.table };
  });
}

/** The bucket axis and the window a bucketed query result reports. */
const BUCKET = '_time_bucket';
const WINDOW = { start: 0, end: 400 };

/**
 * Stamp a fixture with the context a whole-window (unbucketed) query result
 * carries: a window, and no column that names an instant.
 */
function windowed(table: Table): Table {
  return table.withTimeContext({
    window: WINDOW,
    effective: WINDOW,
    shiftMs: 0,
    timezone: 'UTC',
  });
}

/**
 * The bucket column of a fixture, as `Timestamp[MILLISECOND]` — the type a
 * `DateTime64(3)` decodes to, and the one the gap-fill grid recognizes as an
 * axis of instants.
 */
function bucketColumn(values: number[]): Column {
  return Column.fromArray(values, timestamp(TimeUnit.MILLISECOND));
}

/**
 * Stamp a fixture with the time context a bucketed query result carries — the
 * window its rows cover and the column they are bucketed on. Without it a table
 * is just data, and the stat draws no sparkline.
 */
function bucketed(table: Table): Table {
  return table.withTimeContext({
    window: WINDOW,
    effective: WINDOW,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 100, unit: 'milliseconds' } },
  });
}

/**
 * A table carrying `name` as a `foreground`/`background` pair — the shape
 * `@expr/paired_query` emits once a background is declared.
 */
function pairedTable(
  name: string,
  pairs: { foreground: number | null; background: number | null }[],
  extra: Record<string, number[]> = {},
): Table {
  const type = struct([field(PAIR_FOREGROUND, int32()), field(PAIR_BACKGROUND, int32())]);
  const columns: (readonly [string, Column])[] = Object.entries(extra).map(
    ([key, values]) =>
      [key, key === BUCKET ? bucketColumn(values) : Column.fromArray(values)] as const,
  );
  columns.push([
    name,
    Column.fromArray(
      pairs.map((pair) => ({
        [PAIR_FOREGROUND]: pair.foreground,
        [PAIR_BACKGROUND]: pair.background,
      })),
      type,
    ),
  ]);
  return Table.fromColumns(columns);
}

describe('@block/stat', () => {
  // First render is slow because `@block/stat` (and its dependencies) lazy-load
  // through the registry; warm them once so per-test timeouts stay at the default.
  beforeAll(async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/stat': { title: 'warmup', value: { '@expr/literal': 0 } },
    });
    engine.dispose();
  }, 30_000);

  // The conditional case is covered end-to-end on `@block/text`; what matters
  // here is that the slot resolves at all, since a stat folds it into the
  // batched stream rather than resolving it directly.
  test('resolves an expression-valued format', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Payload',
        value: { '@expr/literal': 1500 },
        format: { '@expr/literal': 'bytes' },
      },
    } as never);

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ format: 'bytes' });
    engine.dispose();
  });

  test('a pair value renders as the foreground read against its background', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Errors',
        from: { '@expr/data_table': pairedTable('Errors', [{ foreground: 12, background: 20 }]) },
        value: 'Errors',
        polarity: 'negative',
        delta: 'absolute',
        label: 'vs previous period',
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ value: 12, label: 'vs previous period' });
    expect(stat!.props!.background).toMatchObject({
      value: 20,
      polarity: 'negative',
      delta: 'absolute',
    });

    engine.dispose();
  });

  test('a bigint pair converts to numbers at the stat display boundary', async () => {
    const table = Table.fromColumns([
      ['Rows', pairColumn(Column.fromArray([25n]), Column.fromArray([20n]))],
    ]);
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Rows',
        from: { '@expr/data_table': table },
        value: 'Rows',
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ value: 25, background: { value: 20 } });
    engine.dispose();
  });

  // One paired query, both grains folded into the `Cost` column: `window`
  // (constant) is the headline, `series` (per-bucket) is the sparkline. Row 0
  // of the series field is the *first bucket*, so the headline has to come from
  // `window`. The author writes only `from` + `value` — the series is inferred.
  test('a grain struct supplies the headline and the sparkline from one column', async () => {
    const table = bucketed(
      Table.fromColumns([
        [BUCKET, bucketColumn([100, 200, 300])],
        [
          'Cost',
          grainColumn(
            pairColumn(Column.fromArray([6]), Column.fromArray([4])),
            pairColumn(Column.fromArray([1, 2, 3]), Column.fromArray([0.5, 1, 1.5])),
          ),
        ],
      ]),
    );

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Cost',
        from: { '@expr/data_table': table },
        value: 'Cost',
        label: 'vs previous period',
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ value: 6 });
    expect(stat!.props!.background).toMatchObject({ value: 4 });
    expect(stat!.props!.label).toBe('vs previous period');

    // The sparkline draws both halves of the series field over the time axis.
    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['lineY', 'lineY']);
    const [background, foreground] = marks;
    expect(foreground.options).toMatchObject({ x: BUCKET, y: 'Cost' });
    expect(background.options).toMatchObject({ x: BUCKET, y: 'Cost', opacity: 0.4 });
    // The window opens a bucket before the first reading, and a line breaks at a
    // bucket it has no reading for rather than dipping to zero.
    expect([...foreground.table] as Record<string, number>[]).toEqual([
      { [BUCKET]: 0, Cost: null },
      { [BUCKET]: 100, Cost: 1 },
      { [BUCKET]: 200, Cost: 2 },
      { [BUCKET]: 300, Cost: 3 },
    ]);

    engine.dispose();
  });

  // A metric whose paired-query column carries a series still reads as a bare
  // number when the author suppresses the sparkline — the KPI row where some
  // tiles get a line and some don't.
  test('`series: false` suppresses the sparkline over a bucketed column', async () => {
    const table = bucketed(
      Table.fromColumns([
        [BUCKET, bucketColumn([100, 200, 300])],
        ['Cost', grainColumn(Column.fromArray([6]), Column.fromArray([1, 2, 3]))],
      ]),
    );

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Cost',
        from: { '@expr/data_table': table },
        value: 'Cost',
        series: false,
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ value: 6 });
    // No inner plot at all — the stat is the whole render.
    expect(findNode(snapshot.root!, '@element/plot')).toBeUndefined();

    engine.dispose();
  });

  test('a plain column value carries no background', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Errors',
        from: { '@expr/data_table': [{ Errors: 12 }] },
        value: 'Errors',
        label: 'vs previous period',
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    // No pair ⇒ no comparison; the label still captions the value.
    expect(stat!.props).toMatchObject({ value: 12, label: 'vs previous period' });
    expect(stat!.props!.background).toBeUndefined();

    engine.dispose();
  });

  test('a pair series draws the background beneath the foreground', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        from: {
          '@expr/data_table': pairedTable('Throughput', [{ foreground: 30, background: 21 }]),
        },
        value: 'Throughput',
        series: {
          from: {
            '@expr/data_table': bucketed(
              pairedTable(
                'Throughput',
                [
                  { foreground: 10, background: 7 },
                  { foreground: 20, background: 14 },
                  { foreground: 30, background: 21 },
                ],
                { [BUCKET]: [100, 200, 300] },
              ),
            ),
          },
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['lineY', 'lineY']);

    // Background first (muted), then the foreground on top. Both read the
    // same aligned x, so they overlay on the current window.
    const [background, foreground] = marks;
    expect(background.options).toMatchObject({
      x: BUCKET,
      y: 'Throughput',
      opacity: 0.4,
    });
    expect(foreground.options).toMatchObject({ x: BUCKET, y: 'Throughput' });
    expect(foreground.options).not.toHaveProperty('opacity');

    // Each half is unpacked into a plain column keeping the metric's name,
    // because a plot channel over a materialized table names a column. Both
    // complete the window's grid, so they break at the same empty bucket.
    expect([...foreground.table] as Record<string, number>[]).toEqual([
      { [BUCKET]: 0, Throughput: null },
      { [BUCKET]: 100, Throughput: 10 },
      { [BUCKET]: 200, Throughput: 20 },
      { [BUCKET]: 300, Throughput: 30 },
    ]);
    expect([...background.table] as Record<string, number>[]).toEqual([
      { [BUCKET]: 0, Throughput: null },
      { [BUCKET]: 100, Throughput: 7 },
      { [BUCKET]: 200, Throughput: 14 },
      { [BUCKET]: 300, Throughput: 21 },
    ]);

    engine.dispose();
  });

  // A path shape overlays the two halves on the shared time axis, one mark
  // each. (A `bar` pair takes a different route — it groups per bucket, so its
  // x is the band of halves rather than the time axis; see below.)
  test.each([
    ['line', 'lineY'],
    ['area', 'areaY'],
  ])('series.mark %s draws both halves as %s', async (mark, expected) => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        from: {
          '@expr/data_table': pairedTable('Throughput', [{ foreground: 30, background: 21 }]),
        },
        value: 'Throughput',
        series: {
          from: {
            '@expr/data_table': bucketed(
              pairedTable(
                'Throughput',
                [
                  { foreground: 10, background: 7 },
                  { foreground: 30, background: 21 },
                ],
                { [BUCKET]: [100, 200] },
              ),
            ),
          },
          mark,
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual([expected, expected]);

    engine.dispose();
  });

  // Overlaid bars would hide the background at every shared x, so a pair of
  // bars groups per bucket instead: `fx` holds the bucket, `x` holds the half,
  // so the two windows interleave (then, now, then, now) rather than running
  // one series after the other.
  test('series.mark bar groups the pair per bucket instead of overlaying it', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        from: {
          '@expr/data_table': bucketed(
            pairedTable(
              'Throughput',
              [
                { foreground: 10, background: 7 },
                { foreground: 30, background: 21 },
              ],
              { [BUCKET]: [100, 200] },
            ),
          ),
        },
        value: 'Throughput',
        series: { mark: 'bar' },
      },
    });

    const marks = extractMarks(snapshot);
    const [background, foreground] = marks;
    // The bucket groups (`fx`), the half positions within it (`x`) — so the
    // two windows sit side by side per bucket, not one series after the other.
    expect(background.options).toMatchObject({
      x: '__pair',
      fx: BUCKET,
      y: 'Throughput',
      opacity: 0.4,
    });
    expect(foreground.options).toMatchObject({
      x: '__pair',
      fx: BUCKET,
      y: 'Throughput',
    });
    expect(foreground.options).not.toHaveProperty('opacity');

    // Both halves share the bucket axis — the background having been re-based
    // onto the current window — and differ only in the half they carry. Each
    // covers the window's whole grid, so every bucket keeps its band whether or
    // not the query had a reading in it.
    expect([...background.table] as Record<string, unknown>[]).toEqual([
      { [BUCKET]: 0, Throughput: 0, __pair: PAIR_BACKGROUND },
      { [BUCKET]: 100, Throughput: 7, __pair: PAIR_BACKGROUND },
      { [BUCKET]: 200, Throughput: 21, __pair: PAIR_BACKGROUND },
      { [BUCKET]: 300, Throughput: 0, __pair: PAIR_BACKGROUND },
    ]);
    expect([...foreground.table] as Record<string, unknown>[]).toEqual([
      { [BUCKET]: 0, Throughput: 0, __pair: PAIR_FOREGROUND },
      { [BUCKET]: 100, Throughput: 10, __pair: PAIR_FOREGROUND },
      { [BUCKET]: 200, Throughput: 30, __pair: PAIR_FOREGROUND },
      { [BUCKET]: 300, Throughput: 0, __pair: PAIR_FOREGROUND },
    ]);

    // Within a bucket the earlier window stays on the left; the bucket axis
    // itself needs no pinned domain, since time sorts naturally.
    const plot = findNode(snapshot.root!, '@element/plot');
    expect(plot!.props!.x).toMatchObject({ domain: [PAIR_BACKGROUND, PAIR_FOREGROUND] });

    engine.dispose();
  });

  // A lone bar series has nothing to occlude, so it keeps the time axis on `x`
  // and never groups. That also leaves it on the retag path: the source's time
  // context says its rows are bucketed, which rewrites a bar over the time axis
  // to its bucket-wide `rect` form.
  test('a bar series with no background stays on the time axis', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        value: { '@expr/literal': 30 },
        series: {
          from: {
            '@expr/data_table': bucketed(
              Table.fromArrays(
                { [BUCKET]: [100, 200], Throughput: [10, 30] },
                { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
              ),
            ),
          },
          mark: 'bar',
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['rectY']);
    expect(marks[0].options).toMatchObject({ x: BUCKET });
    expect(marks[0].options).not.toHaveProperty('fx');
    expect(findNode(snapshot.root!, '@element/plot')!.props!.fx).toBeUndefined();

    engine.dispose();
  });

  // A whole-window paired reading has no bucket to band its two bars, so the
  // reducer supplies a constant axis at the window's start — the one shape a
  // one-instant axis draws something with.
  test('a whole-window paired bar groups its halves on a synthetic window axis', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        from: {
          '@expr/data_table': windowed(
            pairedTable('Throughput', [{ foreground: 30, background: 21 }]),
          ),
        },
        value: 'Throughput',
        series: { mark: 'bar' },
      },
    });

    const marks = extractMarks(snapshot);
    const [background, foreground] = marks;
    expect(background.options).toMatchObject({ x: '__pair', fx: '__window', y: 'Throughput' });
    expect(foreground.options).toMatchObject({ x: '__pair', fx: '__window', y: 'Throughput' });
    // Both halves sit at the window's start, so the two bars share one band —
    // and the synthetic axis is not mistaken for a measurement.
    expect([...foreground.table] as Record<string, unknown>[]).toEqual([
      { __window: WINDOW.start, Throughput: 30, __pair: PAIR_FOREGROUND },
    ]);

    engine.dispose();
  });

  test.each([['line'], ['area']])(
    'a whole-window paired %s draws no sparkline at all',
    async (mark) => {
      // A single point carries no shape, and mounting a plot to draw it would
      // halve the tile for nothing.
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/stat': {
          title: 'Throughput',
          from: {
            '@expr/data_table': windowed(
              pairedTable('Throughput', [{ foreground: 30, background: 21 }]),
            ),
          },
          value: 'Throughput',
          series: { mark },
        },
      });

      expect(findNode(snapshot.root!, '@element/plot')).toBeUndefined();
      expect(findNode(snapshot.root!, '@element/stat')!.props).toMatchObject({ value: 30 });

      engine.dispose();
    },
  );

  test('a whole-window reading with no background draws no sparkline', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        from: { '@expr/data_table': windowed(Table.fromArrays({ Throughput: [30] })) },
        value: 'Throughput',
        series: { mark: 'bar' },
      },
    });

    expect(findNode(snapshot.root!, '@element/plot')).toBeUndefined();
    engine.dispose();
  });

  test('a scalar value needs no table', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Duration',
        value: { '@expr/literal': 1240 },
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ value: 1240 });
    expect(stat!.props!.background).toBeUndefined();

    engine.dispose();
  });

  test('value color resolves through context and rides to the stat element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: { breached: { '@expr/literal': true } },
        '@block/stat': {
          title: 'Error rate',
          value: { '@expr/literal': 0.2 },
          color: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'breached' },
                cases: { true: { '@expr/literal': 'error' } },
                default: { '@expr/literal': 'default' },
              },
            },
          },
        },
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat).toBeDefined();
    expect(stat!.props).toMatchObject({ value: 0.2, color: 'error' });

    engine.dispose();
  });

  test('a literal value color and an omitted one thread through verbatim', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Warnings',
        value: { '@expr/literal': 3 },
        color: 'warning',
      },
    });

    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ color: 'warning' });

    engine.render({
      '@block/stat': { title: 'Warnings', value: { '@expr/literal': 3 } },
    });
    await engine.waitUntilSettled();

    const untinted = findNode(unwrapBoundary(engine.buildSnapshot().root!), '@element/stat');
    expect(untinted).toBeDefined();
    expect((untinted!.props as { color?: string }).color).toBeUndefined();

    engine.dispose();
  });

  test('user-supplied x (non-timeseries) draws both halves on that x', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Active users',
        value: { '@expr/literal': 3 },
        series: {
          from: {
            '@expr/data_table': pairedTable(
              'y',
              [
                { foreground: 1, background: 4 },
                { foreground: 2, background: 5 },
                { foreground: 3, background: 6 },
              ],
              { idx: [1, 2, 3] },
            ),
          },
          x: 'idx',
          value: 'y',
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['lineY', 'lineY']);
    const [background, foreground] = marks;
    expect(background.options).toMatchObject({ x: 'idx', y: 'y', opacity: 0.4 });
    expect(foreground.options).toMatchObject({ x: 'idx', y: 'y' });

    engine.dispose();
  });

  test('a plain series renders a single mark', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'p95 latency',
        value: { '@expr/literal': 1240 },
        series: {
          from: {
            '@expr/data_table': bucketed(
              Table.fromArrays(
                { [BUCKET]: [100, 200], y: [1000, 1240] },
                { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
              ),
            ),
          },
          value: 'y',
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['lineY']);
    expect(marks[0].options).toMatchObject({ x: BUCKET, y: 'y' });

    engine.dispose();
  });

  test('series.color splits the bars into one band per value', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Runs / hour',
        value: { '@expr/literal': 1692 },
        series: {
          from: {
            '@expr/data_table': bucketed(
              Table.fromArrays(
                {
                  [BUCKET]: [100, 100, 200, 200],
                  Outcome: ['completed', 'failed', 'completed', 'failed'],
                  RunCount: [90, 10, 80, 20],
                },
                { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
              ),
            ),
          },
          value: 'RunCount',
          mark: 'bar',
          color: 'Outcome',
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['rectY']);
    expect(marks[0].options).toMatchObject({ x: BUCKET, y: 'RunCount', fill: 'Outcome' });

    engine.dispose();
  });

  test('series with no named column infers the sole non-time column', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        value: { '@expr/literal': 30 },
        series: {
          from: {
            '@expr/data_table': bucketed(
              Table.fromArrays(
                { [BUCKET]: [100, 200, 300], Throughput: [10, 20, 30] },
                { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
              ),
            ),
          },
        },
      },
    });

    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['lineY']);
    expect(marks[0].options).toMatchObject({ x: BUCKET, y: 'Throughput' });

    engine.dispose();
  });

  test('the block `from` is the default table for the series', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        from: {
          '@expr/data_table': bucketed(
            Table.fromArrays(
              { [BUCKET]: [100, 200], Throughput: [10, 30] },
              { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
            ),
          ),
        },
        value: 'Throughput',
        series: {},
      },
    });

    // Row 0 of the value column is the reading; the series reads the same table.
    const stat = findNode(snapshot.root!, '@element/stat');
    expect(stat!.props).toMatchObject({ value: 10 });
    const marks = extractMarks(snapshot);
    expect(marks.map((m) => m.type)).toEqual(['lineY']);
    expect(marks[0].options).toMatchObject({ x: BUCKET, y: 'Throughput' });

    engine.dispose();
  });

  test('a compact stat labels its title small, tightens its panel, and caps the sparkline strip', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        compact: { '@expr/literal': true },
        from: {
          '@expr/data_table': bucketed(
            Table.fromArrays(
              { [BUCKET]: [100, 200], Throughput: [10, 30] },
              { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
            ),
          ),
        },
        value: 'Throughput',
      },
    });

    // Surface and sizing keep their defaults; the panel component reads the
    // elevated surface to pick between `padding` and `elevatedPadding`.
    const panel = findNode(snapshot.root!, '@element/panel')!;
    const { children, ...panelProps } = panel.props!;
    expect(panelProps).toEqual({
      chrome: true,
      padding: 'md',
      elevatedPadding: 'none',
      gap: 'xs',
      height: 'fill',
      overflow: 'scroll',
    });
    const { title } = children as { title: SnapshotNode };
    expect(findNode(title, '@element/text')!.props).toMatchObject({
      text: 'Throughput',
      size: 'xs',
      color: 'muted',
    });

    const row = unwrapBoundary(snapshot.root!);
    expect(row.props).toMatchObject({ direction: 'row', alignItems: 'center' });
    expect(findNode(row, '@element/stat')!.props).toMatchObject({ value: 10, compact: true });
    const [, sparkline] = row.props!.children as SnapshotNode[];
    expect(sparkline.props).toMatchObject({ width: 'fill', height: '8r' });

    engine.dispose();
  });

  test('an authored padding applies on every surface of a compact stat', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        compact: true,
        padding: 'sm',
        value: { '@expr/literal': 12 },
      },
    });

    const panel = findNode(snapshot.root!, '@element/panel')!;
    expect(panel.props).toMatchObject({ padding: 'sm' });
    expect(panel.props).not.toHaveProperty('elevatedPadding');
    engine.dispose();
  });

  test("a compact stat's description icon takes the title's text size", async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stat': {
        title: 'Throughput',
        description: 'Requests per second',
        compact: true,
        value: { '@expr/literal': 12 },
      },
    });

    const panel = findNode(snapshot.root!, '@element/panel')!;
    const { description } = panel.props!.children as { description: SnapshotNode };
    expect(description).toMatchObject({
      type: '@element/tooltip',
      props: { content: 'Requests per second', size: 'xs' },
    });
    engine.dispose();
  });
});

test('a refreshed series reaches the sparkline without creating its sources again', async () => {
  let created = 0;
  class CountedDataTable extends DataTableExpression {
    constructor(env: ExpressionEnvironment) {
      super(env);
      created++;
    }
  }
  const series = (values: number[]) =>
    bucketed(
      Table.fromColumns([
        [BUCKET, bucketColumn([100, 200, 300])],
        ['Cost', Column.fromArray(values)],
      ]),
    );
  const series$ = new BehaviorSubject(series([1, 2, 3]));
  const engine = await createTestEngine(undefined, { '@expr/data_table': CountedDataTable });
  engine.getRootContext().set('series', series$);
  const costs = () =>
    extractMarks(buildUnwrappedSnapshot(engine)).map((mark) =>
      [...mark.table].map((row) => (row as Record<string, unknown>).Cost),
    );
  try {
    await renderUnwrappedAndSettle(engine, {
      '@block/stat': {
        title: 'Cost',
        from: { '@expr/data_table': { '@expr/get_context': 'series' } },
        value: 'Cost',
      },
    });
    expect(costs()).toEqual([[null, 1, 2, 3]]);
    const initial = created;

    series$.next(series([4, 5, 6]));
    await engine.waitUntilSettled();

    expect(costs()).toEqual([[null, 4, 5, 6]]);
    expect(created).toBe(initial);
  } finally {
    engine.dispose();
  }
});

describe('@block/stat query executions', () => {
  /** Renders `stat` over a counting database and returns how often each statement ran. */
  async function executionsOf(stat: Block): Promise<Record<string, number>> {
    const executed: Record<string, number> = {};
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          const sql = toFragmentObject(query).sql;
          executed[sql] = (executed[sql] ?? 0) + 1;
          return Table.fromArrays({ v: [1] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
        block: stat,
      },
    } as Block);
    engine.dispose();
    return executed;
  }

  test('runs `from` once for the reading and the default series', async () => {
    expect(
      await executionsOf({
        '@block/stat': { title: 'V', from: { '@expr/query': 'SELECT v FROM t' }, value: 'v' },
      }),
    ).toEqual({ 'SELECT v FROM t': 1 });
  });

  test('runs an authored `series.from` beside `from`', async () => {
    expect(
      await executionsOf({
        '@block/stat': {
          title: 'V',
          from: { '@expr/query': 'SELECT v FROM t' },
          value: 'v',
          series: { from: { '@expr/query': 'SELECT v FROM s' } },
        },
      }),
    ).toEqual({ 'SELECT v FROM t': 1, 'SELECT v FROM s': 1 });
  });
});
