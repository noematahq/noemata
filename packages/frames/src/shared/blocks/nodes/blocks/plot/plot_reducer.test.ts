import { describe, expect, test, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import mapValues from 'lodash-es/mapValues.js';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type { BrushOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import {
  createTestEngine,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { FILTER_CONTEXT_KEY, createFilterAPI } from '../../../runtime/filter_context.ts';
import { ownFilters } from '../../../runtime/filter_test_helpers.ts';
import type { ValueRange } from '../../../runtime/range_filter.ts';
import type { MarkWithDataTable } from '../plot/mark_with_data_table.ts';
import { SERIES_COLUMN, VALUE_COLUMN } from './fold_value_series.ts';

/** The bucket column a timeseries query selects, and the window `withTimerange` provides. */
const BUCKET = '_time_bucket';
const WINDOW = { start: 0, end: 1_000_000 };

/**
 * A table stamped as an hourly-bucketed result over {@link WINDOW} — what a
 * timeseries query hands the reducer, so the marks over it default their domain
 * axis and retag over time. The bucket is `Timestamp[MILLISECOND]`, the type a
 * `DateTime64(3)` decodes to, so the axis a mark binds is really temporal.
 */
function bucketedTable(buckets: number[], columns: Record<string, unknown[]> = {}): Table {
  return Table.fromArrays(
    { [BUCKET]: buckets, ...columns },
    { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
  ).withTimeContext({
    window: WINDOW,
    effective: WINDOW,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
  });
}

/**
 * An hourly-bucketed result over a three-hour window whose middle bucket the
 * query returned no row for — the shape a sparse timeseries hands a chart.
 */
function hourlyOverThreeHours(): Table {
  const window = { start: 0, end: 3 * 3_600_000 };
  return Table.fromArrays(
    { [BUCKET]: [0, 7_200_000], value: [10, 20] },
    { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
  ).withTimeContext({
    window,
    effective: window,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
  });
}

/** A mock view with a single table — only the engine-query test exercises queryView. */
const MOCK_VIEW: ParameterizedViewNode = parameterizedViewOf({
  spans: { table: 'spans', timestamp: q.cached.syntax.expression('Timestamp'), scalars: new Map() },
});

/** Serialize a lowered mark for readable assertions: its element tag + options. */
function serializeMark(m: MarkWithDataTable) {
  const { type, value: options } = fromExternalVariant(m.mark);
  return { type, options, table: m.table };
}

/** `<day>/<family>` per row of the first mark's table, in row order. */
function seriesRowOrder(props: PlotProps): string[] {
  return props.marks[0]!.table.toRecords().map((row) => `${row.day}/${row.family}`);
}

/** Render a `@block/plot` and return its settled `@element/plot` props. */
async function plotProps(
  block: Block,
): Promise<{ engine: Awaited<ReturnType<typeof createTestEngine>>; props: PlotProps }> {
  const engine = await createTestEngine(
    undefined,
    undefined,
    undefined,
    createMockFrameRuntime({ view: MOCK_VIEW }),
  );
  const snapshot = await renderUnwrappedAndSettle(engine, withTimerange(block));
  expect(snapshot.root!.type).toBe('@element/plot');
  return { engine, props: snapshot.root!.props as unknown as PlotProps };
}

interface PlotProps {
  marks: MarkWithDataTable[];
  x?: Record<string, unknown>;
  y?: Record<string, unknown>;
  color?: Record<string, unknown>;
  fx?: Record<string, unknown>;
  compact?: boolean;
  aspectRatio?: number;
  seriesFilter?: { column: string; tables: string[] };
  onFilterMenuOpenChange: (open: boolean) => void;
  filtersPending: boolean;
  onBrushFilter?: (axis: 'x' | 'y', range: ValueRange) => void;
}

/**
 * Render a `@block/plot` whose view declares `boundColumns` as scalars — the
 * gate for the legend's filter/exclude actions (string-typed view columns).
 */
async function plotPropsWithBindings(
  block: Block,
  boundColumns: string[],
): Promise<{
  engine: Awaited<ReturnType<typeof createTestEngine>>;
  props: PlotProps;
  columns: ReturnType<typeof vi.fn>;
}> {
  const view: ParameterizedViewNode = parameterizedViewOf({
    spans: {
      table: 'spans',
      timestamp: q.cached.syntax.expression('Timestamp'),
      scalars: new Map(
        boundColumns.map((column) => [column, { title: column, expression: column }]),
      ),
    },
  });
  const columns = vi.fn(async () => new Set(boundColumns));
  const engine = await createTestEngine(
    undefined,
    undefined,
    undefined,
    createMockFrameRuntime({
      view,
      // A view table resolves its physical columns plus its per-row scalars, so
      // a faithful answer carries the bound columns.
      metadata: { columnNames: columns },
    }),
  );
  const snapshot = await renderUnwrappedAndSettle(
    engine,
    withTimerange({ '@block/filter_context': { block } }),
  );
  return { engine, columns, props: snapshot.root!.props as unknown as PlotProps };
}

/** Wrap a block in a `@block/context` that provides `timerange`. */
function withTimerange(block: Block): Block {
  return {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1_000_000 } },
      },
      block,
    },
  };
}

describe('@block/plot', () => {
  test('lowers a single mark to one @element/plot mark', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': [{ service: 'foo', count: 1 }] },
          x: 'service',
          y: 'count',
        },
      },
    });
    expect(props.marks).toHaveLength(1);
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('barY');
    expect(m.options.x).toBe('service');
    expect(m.options.y).toBe('count');
    engine.dispose();
  });

  test('overlays a multi plot’s marks, each lowered in order', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        multi: {
          from: { '@expr/data_table': [{ [BUCKET]: 0, avg: 10, p99: 99 }] },
          marks: [{ line_y: { x: BUCKET, y: 'avg' } }, { dot: { x: BUCKET, y: 'p99' } }],
        },
      },
    });
    expect(props.marks).toHaveLength(2);
    expect(serializeMark(props.marks[0]).type).toBe('lineY');
    expect(serializeMark(props.marks[1]).type).toBe('dot');
    engine.dispose();
  });

  test('defaults an omitted time domain to the source’s own time axis', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': bucketedTable([0], { value: [10] }) },
          y: 'value',
        },
      },
    });
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('lineY');
    expect(m.options.x).toBe(BUCKET);
    expect(m.options.y).toBe('value');
    engine.dispose();
  });

  test('re-lowers only when the source names a different time axis', async () => {
    // Every downstream memo keys on the lowered mark, so a fresh result under
    // the same window must not mint a new one — and a source that emits a
    // contextless placeholder before its real table must re-lower exactly once.
    const engine = await createTestEngine();
    const block = withTimerange({
      '@block/context': {
        id: 'ctx',
        extend: { src: { '@expr/state': Table.fromArrays({ value: [10] }) } },
        block: {
          '@block/plot': {
            line_y: { from: { '@expr/data_table': { '@expr/get_context': 'src' } }, y: 'value' },
          },
        },
      },
    } as unknown as Block);
    const entry = () =>
      (unwrapBoundary(engine.buildSnapshot().root!).props as unknown as PlotProps).marks[0]!;
    const emit = async (table: Table) => {
      engine.getContextById('ctx').setBindingValue('src', table);
      await engine.waitUntilSettled();
    };

    await renderUnwrappedAndSettle(engine, block);
    const untimed = entry().mark;
    expect(serializeMark(entry()).options.x).toBeUndefined();

    await emit(bucketedTable([0], { value: [10] }));
    const bound = entry().mark;
    expect(serializeMark(entry()).options.x).toBe(BUCKET);
    expect(bound).not.toBe(untimed);

    // Same window, new rows: the lowered mark is the one already handed out.
    await emit(bucketedTable([0, 3_600_000], { value: [10, 20] }));
    expect(entry().mark).toBe(bound);

    engine.dispose();
  });

  test('leaves the domain axis unbound when the source has no time axis', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': [{ [BUCKET]: 0, value: 10 }] },
          y: 'value',
        },
      },
    });
    const m = serializeMark(props.marks[0]);
    expect(m.options.x).toBeUndefined();
    expect(m.options.y).toBe('value');
    engine.dispose();
  });

  test('folds a value list to one series-coloured mark', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: {
            '@expr/data_table': bucketedTable([0, 1], { avg: [10, 12], p95: [20, 22] }),
          },
          y: ['avg', 'p95'],
          label: ['Average', 'P95'],
        },
      },
    });
    expect(props.marks).toHaveLength(1);
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('lineY');
    // The value list folds to long form: a line reads `__value`, coloured (a line
    // strokes) by the `__series` column the fold appends.
    expect(m.options.x).toBe(BUCKET);
    expect(m.options.y).toBe(VALUE_COLUMN);
    expect(m.options.stroke).toBe(SERIES_COLUMN);
    const names = m.table.fields().map((f) => f.name);
    expect(names).toContain(SERIES_COLUMN);
    expect(names).toContain(VALUE_COLUMN);
    engine.dispose();
  });

  test('changes: true synthesizes one point annotation over @expr/changes', async () => {
    const buckets = Array.from({ length: 100 }, (_, t) => t * 3_600_000);
    const requests = Array.from({ length: 100 }, (_, t) => (t < 50 ? 0 : 8) + (t % 7) * 0.01);
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': bucketedTable(buckets, { requests }) },
          y: 'requests',
          changes: true,
        },
      },
    });
    // The line mark plus the sugar's ruleX; the annotation flows through the
    // same pipeline as any hand-authored annotation, so its stroke is a row
    // accessor (per-row severity → palette CSS) and stroke_dasharray is a
    // row accessor over the wrapper query's `_line` column.
    expect(props.marks.map((m) => serializeMark(m).type)).toEqual([
      'lineY',
      'ruleX',
      'dot',
      'text',
    ]);
    const rule = serializeMark(props.marks[1]);
    expect(rule.options.x).toBe(BUCKET);
    // Per-row severity → CSS via a materialised column that annotation
    // lowering derives from the wrapper query's `severity` column.
    expect(rule.options.stroke).toBe('__annotation_color');
    // Wrapper query filters non-change rows; one change row lands in the table.
    expect(rule.table.numRows).toBe(1);
    expect(rule.table.hasColumn('__annotation_color')).toBe(true);
    engine.dispose();
  });

  test('changes on a mark faceted by fy binds the facet on its annotation marks', async () => {
    const buckets = Array.from({ length: 100 }, (_, t) => t * 3_600_000);
    const step = (t: number) => (t < 50 ? 0 : 8) + (t % 7) * 0.01;
    const flat = (t: number) => 3 + (t % 5) * 0.01;
    const both = buckets.flatMap((bucket) => [bucket, bucket]);
    const service = buckets.flatMap(() => ['api', 'web']);
    const requests = buckets.flatMap((_, t) => [step(t), flat(t)]);
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': bucketedTable(both, { service, requests }) },
          y: 'requests',
          fy: 'service',
          changes: true,
        },
      },
    });
    expect(props.marks.map((m) => serializeMark(m).type)).toEqual([
      'lineY',
      'ruleX',
      'dot',
      'text',
    ]);
    for (const mark of props.marks.slice(1)) {
      expect((serializeMark(mark).options as Record<string, unknown>).fy).toBe('service');
    }
    const rule = serializeMark(props.marks[1]);
    expect(rule.table.numRows).toBe(1);
    expect(rule.table.getChild('service').toArray()).toEqual(['api']);
    engine.dispose();
  });

  test('changes knobs forward to the detector', async () => {
    const buckets = Array.from({ length: 100 }, (_, t) => t * 3_600_000);
    const requests = Array.from({ length: 100 }, (_, t) => (t < 50 ? 0 : 8) + (t % 7) * 0.01);
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': bucketedTable(buckets, { requests }) },
          y: 'requests',
          changes: { min_magnitude: 99 },
        },
      },
    });
    // The floor drops every change; the annotation's data table is empty,
    // but the mark still lands in the list (with 0 rows).
    expect(props.marks.map((m) => serializeMark(m).type)).toEqual([
      'lineY',
      'ruleX',
      'dot',
      'text',
    ]);
    expect(props.marks[1]!.table.numRows).toBe(0);
    engine.dispose();
  });

  test('a multi does not cascade `changes` to its layers; it is authored per series mark', async () => {
    const buckets = Array.from({ length: 100 }, (_, t) => t * 3_600_000);
    const requests = Array.from({ length: 100 }, (_, t) => (t < 50 ? 0 : 8) + (t % 7) * 0.01);
    // `changes` on `multi`'s shared block is a schema error (see
    // `PlotMarkChanges`); cast around the type so we can assert the runtime
    // normalizer strips it.
    const block = {
      '@block/plot': {
        multi: {
          from: { '@expr/data_table': bucketedTable(buckets, { requests }) },
          changes: true,
          marks: [
            { line_y: { y: 'requests', changes: true } },
            { dot: { x: BUCKET, y: 'requests' } },
          ],
        },
      },
    } as unknown as Block;
    const { engine, props } = await plotProps(block);
    // Marks first, then annotations. The line's `changes: true` produces
    // the change annotation — a ruleX for the vertical rule, a dot for the
    // marker at the top of the frame, and a text mark for the kind caption.
    // The multi's `changes: true` is stripped and produces nothing.
    expect(props.marks.map((mark) => serializeMark(mark).type)).toEqual([
      'lineY',
      'dot',
      'ruleX',
      'dot',
      'text',
    ]);
    engine.dispose();
  });

  test('a provisional change lands in the wrapper query result (all change rules are solid)', async () => {
    // Numeric axis, no time context: the step holding only the last five
    // points is a provisional change.
    const rows = Array.from({ length: 60 }, (_, t) => ({
      t,
      requests: (t < 55 ? 0 : 8) + (t % 7) * 0.01,
    }));
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': rows },
          x: 't',
          y: 'requests',
          changes: true,
        },
      },
    });
    expect(props.marks.map((m) => serializeMark(m).type)).toEqual([
      'lineY',
      'ruleX',
      'dot',
      'text',
    ]);
    const rule = serializeMark(props.marks[1]);
    // Plot's `strokeDasharray` isn't a per-row channel, so the sugar keeps
    // every change rule solid — provisional stays a data-side attribute
    // the tooltip can surface, not a visual distinction on the rule.
    expect((rule.options as Record<string, unknown>).stroke_dasharray).toBeUndefined();
    // The provisional column still rides in the annotation table for
    // consumers (a tooltip detail column, an author's own transform).
    expect(rule.table.hasColumn('provisional')).toBe(true);
    engine.dispose();
  });

  test('forwards authored scales to the element', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': [{ service: 'foo', count: 0 }] },
          x: 'service',
          y: 'count',
          scales: { y: { label: 'Count', type: 'linear' }, color: { scheme: 'blues' } },
        },
      },
    });
    // The y axis merges the author's label/type over the inferred (magnitude) shape.
    expect(props.y).toMatchObject({ label: 'Count', type: 'linear' });
    expect(props.color).toEqual({ scheme: 'blues' });
    engine.dispose();
  });

  test('resolves an expression-valued scale format before lowering', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': [{ service: 'foo', count: 0 }] },
          x: 'service',
          y: 'count',
          scales: { y: { format: { '@expr/literal': 'bytes' } } },
        },
      },
    } as never);

    // The element has no compiler, so what reaches it must be the literal.
    expect(props.y).toMatchObject({ format: 'bytes' });
    engine.dispose();
  });

  /**
   * A folded channel that follows a control changes how many series there are,
   * so the label list has to come from the same choice — an expression at the
   * whole-`label` position, not one per authored item.
   */
  test('folds a value list and its labels from one expression each', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: {
            '@expr/data_table': [
              { [BUCKET]: 0, avg: 10, p95: 20 },
              { [BUCKET]: 1, avg: 12, p95: 22 },
            ],
          },
          y: { '@expr/literal': ['avg', 'p95'] },
          label: { '@expr/literal': ['Average', 'P95'] },
        },
      },
    });
    expect(props.marks).toHaveLength(1);
    const m = serializeMark(props.marks[0]);
    expect(m.options.stroke).toBe(SERIES_COLUMN);
    const series = m.table.getChild(SERIES_COLUMN)!.toArray();
    expect([...new Set(series)].sort()).toEqual(['Average', 'P95']);
    engine.dispose();
  });

  test('resolves an expression-valued scale label before lowering', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_x: {
          from: { '@expr/data_table': [{ service: 'foo', amount: 3 }] },
          y: 'service',
          x: 'amount',
          scales: { x: { label: { '@expr/literal': 'Tokens' } } },
        },
      },
    } as never);

    // A chart whose measure is picked at runtime names its axis from the same
    // state; the element has no compiler, so it must arrive literal.
    expect(props.x).toMatchObject({ label: 'Tokens' });
    engine.dispose();
  });

  test('resolves an expression-valued scale domain before lowering', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': [{ service: 'foo', count: 1 }] },
          x: 'service',
          y: 'count',
          color: 'service',
          scales: { color: { domain: { '@expr/literal': ['low', 'high'] } } },
        },
      },
    } as never);

    // The domain is what orders a stack and its legend, so it has to reach the
    // element as a literal list rather than the expression the author wrote.
    expect(props.color).toMatchObject({ domain: ['low', 'high'] });
    engine.dispose();
  });

  test('resolves an expression-valued scale zero before lowering', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': [{ [BUCKET]: 0, count: 10 }] },
          y: 'count',
          scales: { y: { zero: { '@expr/literal': true } } },
        },
      },
    } as never);

    expect(props.y).toMatchObject({ zero: true });
    engine.dispose();
  });

  test('resolves an expression-valued facet format too', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': [{ service: 'foo', region: 'eu', count: 1 }] },
          x: 'service',
          y: 'count',
          fx: 'region',
          scales: { fx: { format: { '@expr/literal': 'percent' } } },
        },
      },
    } as never);

    // A facet band is lowered like any other scale, so its format arrives
    // literal rather than as the expression the author wrote.
    expect(props.fx).toMatchObject({ format: 'percent' });
    engine.dispose();
  });

  test('forwards an authored threshold colour scale to the element', async () => {
    // A quantitative `color` channel infers a continuous ramp; an authored
    // `threshold` family bins it into discrete swatches (a calendar).
    const { engine, props } = await plotProps({
      '@block/plot': {
        cell: {
          from: { '@expr/data_table': [{ x: 'A', y: '1', count: 5 }] },
          x: 'x',
          y: 'y',
          color: 'count',
          scales: {
            color: { type: 'threshold', domain: [1, 4, 7], scheme: 'greens', unknown: '#ebedf0' },
          },
        },
      },
    });
    expect(props.color).toMatchObject({
      type: 'threshold',
      domain: [1, 4, 7],
      scheme: 'greens',
      unknown: '#ebedf0',
    });
    engine.dispose();
  });

  test('lowers aspect_ratio to the element as aspectRatio', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        cell: {
          from: { '@expr/data_table': [{ x: 'A', y: '1', count: 5 }] },
          x: 'x',
          y: 'y',
          color: 'count',
          aspect_ratio: 1,
        },
      },
    });
    expect(props.aspectRatio).toBe(1);
    engine.dispose();
  });

  test('lowers border_radius onto a rect-family (cell) mark', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        cell: {
          from: { '@expr/data_table': [{ x: 'A', y: '1', count: 5 }] },
          x: 'x',
          y: 'y',
          color: 'count',
          border_radius: 2,
        },
      },
    });
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('cell');
    expect(m.options).toMatchObject({ border_radius: 2 });
    engine.dispose();
  });

  test('a non-rect mark still lowers cleanly (border_radius is off its schema entirely)', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        dot: {
          from: { '@expr/data_table': [{ x: 1, y: 2 }] },
          x: 'x',
          y: 'y',
        },
      },
    });
    expect(serializeMark(props.marks[0]).options).not.toHaveProperty('border_radius');
    engine.dispose();
  });

  test('calendar `week` grid expands to a cell with contribution defaults', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        calendar: {
          from: { '@expr/data_table': [{ week: 0, dow: 1, count: 5 }] },
          x: 'week',
          y: 'dow',
          color: 'count',
          interval: 'week',
        },
      },
    });
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('cell');
    // Rounded corners from the calendar expansion (a plain cell stays square);
    // `color` routes to `fill`; a px gutter via `inset` (half the default 2px
    // `gap` per side).
    expect(m.options).toMatchObject({
      x: 'week',
      y: 'dow',
      fill: 'count',
      border_radius: 2,
      inset: 1,
    });
    // Fills the container (no forced aspect), quantile colour derived from data,
    // hidden x, weekday y labels.
    expect(props.aspectRatio).toBeUndefined();
    expect(props.color).toMatchObject({ type: 'quantile', n: 5, scheme: 'blues' });
    expect(props.color).not.toHaveProperty('domain');
    expect(props.x).toMatchObject({ axis: false, gap: 0 });
    expect(props.y).toMatchObject({ format: { day: 'narrow' }, gap: 0 });
    engine.dispose();
  });

  test('calendar `day` grid expands to a punch card (visible weekday x, no forced aspect)', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        calendar: {
          from: { '@expr/data_table': [{ dow: 1, hour: 9, count: 5 }] },
          x: 'dow',
          y: 'hour',
          color: 'count',
          interval: 'day',
          cell_gap: 4,
        },
      },
    });
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('cell');
    // `cell_gap: 4` → 2px inset per side.
    expect(m.options).toMatchObject({ x: 'dow', y: 'hour', fill: 'count', inset: 2 });
    // Fills the container (no forced aspect), the same quantile colour as the week
    // grid, weekday `day` x labels.
    expect(props.aspectRatio).toBeUndefined();
    expect(props.color).toMatchObject({ type: 'quantile', n: 5, scheme: 'blues' });
    expect(props.x).toMatchObject({ format: { day: 'short' }, gap: 0 });
    engine.dispose();
  });

  test('forwards the compact flag to the element', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': [{ [BUCKET]: 0, value: 10 }] },
          y: 'value',
          compact: true,
        },
      },
    });
    expect(props.compact).toBe(true);
    engine.dispose();
  });

  test('runs a query `from` through engine.query and uses its table', async () => {
    const mockDataTable = Table.fromDocuments([{ service: 'foo', count: 0 }]);
    const engineQuerySpy = vi.fn(async () => mockDataTable);
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({ view: MOCK_VIEW, engine: { query: engineQuerySpy } }),
    );
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      withTimerange({
        '@block/plot': {
          bar_y: {
            from: { '@expr/query': 'SELECT service, count() AS count FROM spans GROUP BY ALL' },
            x: 'service',
            y: 'count',
          },
        },
      }),
    );
    expect(engineQuerySpy).toHaveBeenCalled();
    const props = snapshot.root!.props as unknown as PlotProps;
    // A window is in scope, so the runtime appends its system columns and the
    // mark table is a superset of the query result rather than that instance.
    expect(props.marks[0].table.toRecords()).toMatchObject([{ service: 'foo', count: 0 }]);
    engine.dispose();
  });

  test('merges the shared multi data into each mark; a mark’s own `from` wins', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        multi: {
          from: { '@expr/data_table': [{ shared_x: 1, shared_y: 2 }] },
          marks: [
            {
              bar_y: {
                from: { '@expr/data_table': [{ own_x: 'a', own_y: 5 }] },
                x: 'own_x',
                y: 'own_y',
              },
            },
            { dot: { x: 'shared_x', y: 'shared_y' } },
          ],
        },
      },
    });
    expect(props.marks[0].table.fields().map((f) => f.name)).toEqual(['own_x', 'own_y']);
    expect(props.marks[1].table.fields().map((f) => f.name)).toEqual(['shared_x', 'shared_y']);
    // `from` is consumed into the query, never forwarded as a mark option.
    expect(serializeMark(props.marks[0]).options).not.toHaveProperty('from');
    engine.dispose();
  });

  test('densifies a cell mark on the (x × y) grid', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        cell: {
          from: {
            '@expr/data_table': [
              { x_bin: 'A', y_bin: '1', count: 5 },
              { x_bin: 'B', y_bin: '2', count: 9 },
            ],
          },
          x: 'x_bin',
          y: 'y_bin',
          color: 'count',
        },
      },
    });
    const m = serializeMark(props.marks[0]);
    expect(m.type).toBe('cell');
    expect(m.options.fill).toBe('count');
    // Cross-join fills all 4 (x × y) cells; the 2 absent ones gap-fill with null.
    expect(m.table.numRows).toBe(4);
    engine.dispose();
  });

  test('draws no grid over a bucketed source that returned nothing', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': bucketedTable([], { 'count()': [] }) },
          y: 'count()',
        },
      },
    });
    // Filling the grid here would stand a wall of zeroes in for a query that
    // returned nothing, and the panel's zero-row check would never see zero.
    expect(props.marks.map((entry) => entry.table.numRows)).toEqual([0]);
    engine.dispose();
  });

  test('uses the authored fill for an empty single-series bar bucket', async () => {
    // The window's grid opens at bucket 0; the query only returned the bucket
    // after it, which is kept as it is even though it sits past the grid's end.
    const source = { '@expr/data_table': bucketedTable([3_600_000], { 'count()': [7] }) };

    const zeroFilled = await plotProps({
      '@block/plot': { bar_y: { from: source, y: 'count()' } },
    });
    expect(serializeMark(zeroFilled.props.marks[0]).table.toRecords()).toEqual([
      { [BUCKET]: 0, 'count()': 0 },
      { [BUCKET]: 3_600_000, 'count()': 7 },
    ]);
    zeroFilled.engine.dispose();

    const authored = await plotProps({
      '@block/plot': {
        // Expressible like the channels beside it, so one control can switch
        // what an empty bucket means.
        bar_y: { from: source, y: 'count()', fill: { '@expr/literal': null } },
      },
    });
    expect(serializeMark(authored.props.marks[0]).table.toRecords()).toEqual([
      { [BUCKET]: 0, 'count()': null },
      { [BUCKET]: 3_600_000, 'count()': 7 },
    ]);
    authored.engine.dispose();
  });

  test('breaks a line at an empty bucket when the source is a context table', async () => {
    // `from: <context key>` is wrapped in a query that binds the identifier.
    // The grid rides on the table's time context, so it survives the wrapper
    // and the mark gap-fills against it.
    const { engine, props } = await plotProps({
      '@block/context': {
        extend: { traj: { '@expr/literal': hourlyOverThreeHours() } },
        block: { '@block/plot': { line_y: { from: 'traj', y: 'value' } } },
      },
    } as unknown as Block);
    expect(serializeMark(props.marks[0]).table.toRecords()).toEqual([
      { [BUCKET]: 0, value: 10 },
      { [BUCKET]: 3_600_000, value: null },
      { [BUCKET]: 7_200_000, value: 20 },
    ]);
    engine.dispose();
  });

  test('completes the grid under a wrapping query that shapes the rows', async () => {
    // The grid is the window's, not the returned rows', so a `limit` narrows
    // what came back without narrowing what the chart draws.
    const { engine, props } = await plotProps({
      '@block/context': {
        extend: { traj: { '@expr/literal': hourlyOverThreeHours() } },
        block: {
          '@block/plot': { line_y: { from: 'traj', y: 'value', limit: 1 } },
        },
      },
    } as unknown as Block);
    expect(serializeMark(props.marks[0]).table.toRecords()).toEqual([
      { [BUCKET]: 0, value: 10 },
      { [BUCKET]: 3_600_000, value: null },
      { [BUCKET]: 7_200_000, value: null },
    ]);
    engine.dispose();
  });

  test('orders a mark’s rows by domain, then series', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        area_y: {
          from: {
            '@expr/data_table': [
              { day: 3, family: 'beta', cost: 1 },
              { day: 1, family: 'beta', cost: 2 },
              { day: 3, family: 'alpha', cost: 3 },
              { day: 1, family: 'alpha', cost: 4 },
            ],
          },
          x: 'day',
          y: 'cost',
          color: 'family',
        },
      },
    });
    // A query returns rows in no particular order; the mark's table does.
    expect(seriesRowOrder(props)).toEqual(['1/alpha', '1/beta', '3/alpha', '3/beta']);
    engine.dispose();
  });

  test('layers a stack by the colour scale’s domain', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        area_y: {
          from: {
            '@expr/data_table': [
              { day: 3, family: 'beta', cost: 1 },
              { day: 1, family: 'beta', cost: 2 },
              { day: 3, family: 'alpha', cost: 3 },
              { day: 1, family: 'alpha', cost: 4 },
            ],
          },
          x: 'day',
          y: 'cost',
          color: 'family',
          // An authored domain is the legend order; the stack follows it rather
          // than the series' own collation (which would put alpha first).
          scales: { color: { domain: ['beta', 'alpha'] } },
        },
      },
    });
    expect(props.color?.domain).toEqual(['beta', 'alpha']);
    expect(seriesRowOrder(props)).toEqual(['1/beta', '1/alpha', '3/beta', '3/alpha']);
    engine.dispose();
  });

  test('layers a stack by a palette’s entry order', async () => {
    const { engine, props } = await plotProps({
      '@block/plot': {
        area_y: {
          from: {
            '@expr/data_table': [
              { day: 1, family: 'info', cost: 1 },
              { day: 1, family: 'fatal', cost: 2 },
              { day: 1, family: 'error', cost: 3 },
            ],
          },
          x: 'day',
          y: 'cost',
          color: 'family',
          // A palette with no authored domain resolves to its own entry order
          // — most severe first, which is not the severities' collation.
          scales: { color: { range: { palette: 'severity' } } },
        },
      },
    });
    expect(seriesRowOrder(props)).toEqual(['1/fatal', '1/error', '1/info']);
    engine.dispose();
  });

  test('does not re-query when props are unchanged', async () => {
    const mockDataTable = Table.fromDocuments([{ service: 'foo', count: 0 }]);
    const engineQuerySpy = vi.fn(async () => mockDataTable);
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({ view: MOCK_VIEW, engine: { query: engineQuerySpy } }),
    );
    const block = withTimerange({
      '@block/plot': {
        bar_y: {
          from: { '@expr/query': 'SELECT service, count() AS count FROM spans GROUP BY ALL' },
          x: 'service',
          y: 'count',
        },
      },
    });
    await renderUnwrappedAndSettle(engine, block);
    const firstCallCount = engineQuerySpy.mock.calls.length;
    await renderUnwrappedAndSettle(engine, block);
    expect(engineQuerySpy.mock.calls.length).toBe(firstCallCount);
    engine.dispose();
  });

  describe('brush filter', () => {
    /** A latency heatmap: bucket bands on y, whose brush filters the raw column. */
    const latencyHeatmap = (brush?: BrushOptions): Block => ({
      '@block/plot': {
        cell: {
          from: { '@expr/data_table': [{ [BUCKET]: 0, Bucket: 100, Requests: 3 }] },
          y: 'Bucket',
          color: 'Requests',
          scales: {
            y: {
              domain: [0, 100, 1000],
              format: { duration: { input: 'milliseconds' } },
              ...(brush && { brush }),
            },
          },
        },
      },
    });

    /** Render inside a FilterContext the test holds, so it can read what a brush commits. */
    async function renderWithFilters(block: Block) {
      const api = createFilterAPI({});
      const engine = await createTestEngine(
        undefined,
        undefined,
        undefined,
        createMockFrameRuntime({ view: MOCK_VIEW }),
      );
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        withTimerange({
          '@block/context': {
            extend: { [FILTER_CONTEXT_KEY]: { '@expr/literal': api } },
            block,
          },
        }),
      );
      return { engine, api, props: snapshot.root!.props as unknown as PlotProps };
    }

    test('commits a range predicate on the axis’s declared field, labelled with its format', async () => {
      const { engine, api, props } = await renderWithFilters(
        latencyHeatmap({ filter: { field: 'DurationMs' } }),
      );
      props.onBrushFilter!('y', { start: 100, end: 1000, endInclusive: false });
      expect((await ownFilters(api)).map((filter) => filter.label)).toEqual([
        'DurationMs 100ms – 1s',
      ]);
      engine.dispose();
    });

    test('scopes the predicate to the tables the field exists on', async () => {
      const { engine, api, props } = await renderWithFilters(
        latencyHeatmap({ filter: { field: 'DurationMs', tables: ['spans'] } }),
      );
      props.onBrushFilter!('y', { start: 100, end: 1000, endInclusive: false });
      expect((await ownFilters(api)).map((filter) => filter.tables)).toEqual([['spans']]);
      engine.dispose();
    });

    test('re-brushing the same axis edits its filter in place, in one write', async () => {
      const { engine, api, props } = await renderWithFilters(
        latencyHeatmap({ filter: { field: 'DurationMs' } }),
      );
      props.onBrushFilter!('y', { start: 100, end: 1000, endInclusive: false });
      const emissions: number[] = [];
      const sub = api.allFilters$.subscribe((filters) => emissions.push(filters.length));
      props.onBrushFilter!('y', { start: 1000, end: null, endInclusive: false });
      sub.unsubscribe();
      expect((await ownFilters(api)).map((filter) => filter.label)).toEqual(['DurationMs ≥ 1s']);
      // The replay plus exactly one update — never a remove/add pair, which
      // would re-run every query in the frame against a filterless state.
      expect(emissions).toEqual([1, 1]);
      engine.dispose();
    });

    test('re-brushing after the reader cleared the pill adds a fresh one', async () => {
      const { engine, api, props } = await renderWithFilters(
        latencyHeatmap({ filter: { field: 'DurationMs' } }),
      );
      props.onBrushFilter!('y', { start: 100, end: 1000, endInclusive: false });
      const [entry] = await firstValueFrom(api.ownEntries$);
      api.remove(entry.handle);
      props.onBrushFilter!('y', { start: 10, end: 30, endInclusive: false });
      expect((await ownFilters(api)).map((filter) => filter.label)).toEqual([
        'DurationMs 10ms – 30ms',
      ]);
      engine.dispose();
    });

    test('an axis brushing the timerange commits no filter', async () => {
      const { engine, api, props } = await renderWithFilters(latencyHeatmap({ timerange: {} }));
      props.onBrushFilter!('y', { start: 100, end: 1000, endInclusive: false });
      expect(await ownFilters(api)).toEqual([]);
      engine.dispose();
    });

    test('outside a FilterContext there is nothing to commit to', async () => {
      const { engine, props } = await plotProps(
        latencyHeatmap({ filter: { field: 'DurationMs' } }),
      );
      expect(props.onBrushFilter).toBeUndefined();
      engine.dispose();
    });
  });

  describe('legend filterable columns', () => {
    const coloredBars: Block = {
      '@block/plot': {
        bar_y: {
          from: {
            '@expr/data_table': [
              { service: 'foo', count: 1 },
              { service: 'bar', count: 2 },
            ],
          },
          x: 'service',
          y: 'count',
          color: 'service',
        },
      },
    };

    test('exposes a categorical series column with the view tables that carry it', async () => {
      const { engine, props, columns } = await plotPropsWithBindings(coloredBars, ['service']);
      expect(columns).not.toHaveBeenCalled();
      expect(props.seriesFilter).toBeUndefined();
      props.onFilterMenuOpenChange(true);
      await engine.waitUntilSettled();
      const opened = unwrapBoundary(engine.buildSnapshot().root!).props as unknown as PlotProps;
      expect(columns).toHaveBeenCalledOnce();
      expect(opened.filtersPending).toBe(false);
      expect(opened.seriesFilter).toEqual({ column: 'service', tables: ['spans'] });
      engine.dispose();
    });

    test('omits a series column that does not resolve to a view binding', async () => {
      const { engine, props } = await plotPropsWithBindings(coloredBars, []);
      expect(props.seriesFilter).toBeUndefined();
      engine.dispose();
    });

    test('omits the series filter when no mark carries a categorical colour column', async () => {
      const { engine, props } = await plotPropsWithBindings(
        {
          '@block/plot': {
            bar_y: {
              from: { '@expr/data_table': [{ service: 'foo', count: 1 }] },
              x: 'service',
              y: 'count',
            },
          },
        },
        ['service'],
      );
      expect(props.seriesFilter).toBeUndefined();
      engine.dispose();
    });
  });

  describe('expressible channels', () => {
    /**
     * A view-table plot with context bindings its marks read, and a stubbed
     * query. `selected` are the columns that query comes back with — a view
     * table selects its channels value-as-name, so a mark reading `avg(Duration)`
     * is answered by a column of that name, and the stub has to say so.
     */
    async function viewPlotWithContext(
      block: Block,
      extend: ContextExtend,
      selected: string[] = [],
    ) {
      const row = Object.fromEntries(selected.map((column) => [column, 1]));
      const engineQuerySpy = vi.fn(async () =>
        bucketedTable(
          [0],
          mapValues(row, (v) => [v]),
        ),
      );
      const engine = await createTestEngine(
        undefined,
        undefined,
        undefined,
        createMockFrameRuntime({ view: MOCK_VIEW, engine: { query: engineQuerySpy } }),
      );
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        withTimerange({ '@block/context': { id: 'ctx', extend, block } }),
      );
      return { engine, engineQuerySpy, props: snapshot.root!.props as unknown as PlotProps };
    }

    // A view-table mark selects its channels value-as-name, so the lowered
    // binding is the resolved SQL itself — which only holds if the expression
    // was substituted before `buildMarkQuery` ran.
    test('a channel expression is resolved before the query is built', async () => {
      const { engine, engineQuerySpy, props } = await viewPlotWithContext(
        { '@block/plot': { line_y: { from: 'spans', y: { '@expr/get_context': 'measure' } } } },
        { measure: { '@expr/state': 'avg(Duration)' } },
        ['avg(Duration)'],
      );
      expect(engineQuerySpy).toHaveBeenCalled();
      expect(serializeMark(props.marks[0]!).options).toMatchObject({ y: 'avg(Duration)' });
      engine.dispose();
    });

    test('re-resolves when the bound value changes', async () => {
      const { engine } = await viewPlotWithContext(
        { '@block/plot': { line_y: { from: 'spans', y: { '@expr/get_context': 'measure' } } } },
        { measure: { '@expr/state': 'avg(Duration)' } },
        ['avg(Duration)', 'quantile(0.95)(Duration)'],
      );
      engine.getContextById('ctx').setBindingValue('measure', 'quantile(0.95)(Duration)');
      await engine.waitUntilSettled();
      const props = unwrapBoundary(engine.buildSnapshot().root!).props as unknown as PlotProps;
      expect(serializeMark(props.marks[0]!).options).toMatchObject({
        y: 'quantile(0.95)(Duration)',
      });
      engine.dispose();
    });

    test('resolves one item of a channel list, leaving its siblings alone', async () => {
      // Two values fold to one mark over `__value`; the series column carries
      // each channel's own text, so it shows both the literal and the resolved.
      const { engine, props } = await viewPlotWithContext(
        {
          '@block/plot': {
            line_y: {
              from: { '@expr/data_table': [{ [BUCKET]: 0, p50: 1, p99: 9 }] },
              y: ['p50', { '@expr/get_context': 'measure' }],
            },
          },
        },
        { measure: { '@expr/state': 'p99' } },
      );
      expect(new Set(props.marks[0]!.table.toRecords().map((row) => row[SERIES_COLUMN]))).toEqual(
        new Set(['p50', 'p99']),
      );
      engine.dispose();
    });

    // A channel admits `{ literal }`, so its slot accepts object-producing
    // expressions — every query expression. The schema cannot tell those apart,
    // so the resolved value is checked instead of silently rendering a table.
    test('rejects a table-producing expression in a channel, naming mark and channel', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        // Deliberately invalid: the TS type rejects a table expression here, but
        // authored JSON has no TS — and the schema admits it, because a channel's
        // `{ literal }` arm makes the slot accept objects.
        withTimerange({
          '@block/plot': {
            line_y: {
              from: { '@expr/data_table': [{ [BUCKET]: 0, v: 1 }] },
              y: { '@expr/data_table': [{ oops: 1 }] },
            },
          },
        } as unknown as Block),
      );
      expect(snapshot.errorCount).toBe(1);
      const message = String((snapshot.root?.error as Error | undefined)?.message ?? '');
      expect(message).toContain('`y` channel');
      expect(message).toContain('line_y');
      engine.dispose();
    });

    // A `multi` has 16 channels per mark; the underlying error names none of
    // them, so the collected path is what makes the failure locatable.
    test('attributes a failing channel expression to its mark and channel', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        withTimerange({
          '@block/plot': {
            multi: {
              from: { '@expr/data_table': [{ [BUCKET]: 0, v: 1 }] },
              marks: [
                { line_y: { y: 'v' } },
                { line_y: { y: 'v', color: { '@expr/get_context': 'nope' } } },
              ],
            },
          },
        }),
      );
      expect(snapshot.errorCount).toBe(1);
      expect(String((snapshot.root?.error as Error | undefined)?.message ?? '')).toContain(
        '`1.color`',
      );
      engine.dispose();
    });

    // `where` is deliberately not resolved here — it rides into the structured
    // query the builder emits, whose own walk lifts it out.
    test('a mark `where` expression reaches the built query', async () => {
      const { engine, engineQuerySpy } = await viewPlotWithContext(
        {
          '@block/plot': {
            bar_y: {
              from: 'spans',
              x: 'ServiceName',
              y: 'count()',
              where: { '@expr/get_context': 'predicate' },
              order_by: { all: {} },
            },
          },
        },
        { predicate: { '@expr/state': "SpanKind = 'server'" } },
        ['ServiceName', 'count()'],
      );
      const sql = JSON.stringify(engineQuerySpy.mock.calls);
      expect(sql).toContain("SpanKind = 'server'");
      engine.dispose();
    });

    // Paths carry a list index and a compiler scope holds per-expression state
    // (`@expr/state` seeds its subject once and never re-seeds), so a shifted
    // index must not inherit the removed neighbour's scope.
    test('a removed mark does not leave its state on the survivor', async () => {
      const stateMark = (defaults: string) => ({ line_y: { y: { '@expr/state': defaults } } });
      const plot = (marks: unknown[]) =>
        withTimerange({
          '@block/plot': {
            multi: { from: { '@expr/data_table': [{ [BUCKET]: 0, a: 1, b: 2 }] }, marks },
          },
        } as unknown as Block);
      const engine = await createTestEngine();
      const channels = () =>
        (unwrapBoundary(engine.buildSnapshot().root!).props as unknown as PlotProps).marks.map(
          (m) => serializeMark(m).options.y,
        );

      await renderUnwrappedAndSettle(engine, plot([stateMark('a'), stateMark('b')]));
      expect(channels()).toEqual(['a', 'b']);

      engine.render(plot([stateMark('b')]));
      await engine.waitUntilSettled();
      expect(channels()).toEqual(['b']);
      engine.dispose();
    });

    test('resolves an expression series label', async () => {
      const { engine, props } = await viewPlotWithContext(
        {
          '@block/plot': {
            line_y: {
              from: { '@expr/data_table': [{ [BUCKET]: 0, v: 1 }] },
              y: 'v',
              label: { '@expr/get_context': 'name' },
            },
          },
        },
        { name: { '@expr/state': 'Latency' } },
      );
      expect(props.marks[0]!.table.toRecords()[0]![SERIES_COLUMN]).toBe('Latency');
      engine.dispose();
    });
  });

  // A channel is bound to a column of the resolved table by its own text, so a
  // name the table lacks draws nothing. Only the table that came back can say
  // this, which is why it is checked here rather than against the authored JSON.
  describe('channel columns', () => {
    /** Render a plot and return its error message, or `null` when it rendered. */
    async function plotError(block: Block): Promise<string | null> {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, withTimerange(block));
      engine.dispose();
      return snapshot.errorCount === 0
        ? null
        : String((snapshot.root?.error as Error | undefined)?.message ?? '');
    }

    test('rejects a channel naming a column the source does not produce', async () => {
      const message = await plotError({
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': [{ [BUCKET]: 0, GoGoroutines: 1 }] },
            y: 'Goroutines',
          },
        },
      });
      expect(message).toContain('`y` reads "Goroutines"');
      expect(message).toContain('line_y');
      // Names what it does yield, so the fix is visible without opening the query.
      expect(message).toContain('"GoGoroutines"');
    });

    test('checks every entry of a value list', async () => {
      const message = await plotError({
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': [{ [BUCKET]: 0, P50: 1, P95: 2 }] },
            y: ['P50', 'P90', 'P95'],
          },
        },
      });
      expect(message).toContain('"P90"');
    });

    // A view table selects its channels value-as-name, so a channel the database
    // renames comes back under a name the mark never asks for — same silent
    // empty mark, and the same check catches it.
    test('rejects a view-table channel the database named differently', async () => {
      const engine = await createTestEngine(
        undefined,
        undefined,
        undefined,
        createMockFrameRuntime({
          view: MOCK_VIEW,
          engine: { query: async () => bucketedTable([0], { 'count()': [1] }) },
        }),
      );
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        withTimerange({ '@block/plot': { line_y: { from: 'spans', y: 'count(*)' } } }),
      );
      expect(String((snapshot.root?.error as Error | undefined)?.message)).toContain(
        '`y` reads "count(*)"',
      );
      engine.dispose();
    });

    test('still checks a source that came back with no rows', async () => {
      const engine = await createTestEngine(
        undefined,
        undefined,
        undefined,
        createMockFrameRuntime({
          view: MOCK_VIEW,
          engine: { query: async () => bucketedTable([], { 'count()': [] }) },
        }),
      );
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        withTimerange({ '@block/plot': { line_y: { from: 'spans', y: 'avg(Duration)' } } }),
      );
      expect(String((snapshot.root?.error as Error | undefined)?.message)).toContain(
        '`y` reads "avg(Duration)"',
      );
      engine.dispose();
    });

    test('accepts a channel bound to the time axis by name', async () => {
      expect(
        await plotError({
          '@block/plot': {
            line_y: {
              from: { '@expr/data_table': [{ [BUCKET]: 0, v: 1 }] },
              x: BUCKET,
              y: 'v',
            },
          },
        }),
      ).toBeNull();
    });

    test('says nothing about a source with no columns to check against', async () => {
      expect(
        await plotError({
          '@block/plot': { line_y: { from: { '@expr/data_table': [] }, y: 'Anything' } },
        }),
      ).toBeNull();
    });

    test('ignores a constant-only mark, which reads no data', async () => {
      expect(
        await plotError({
          '@block/plot': {
            multi: {
              from: { '@expr/data_table': [{ [BUCKET]: 0, v: 1 }] },
              marks: [{ line_y: { y: 'v' } }, { rule_y: { y: 100 } }],
            },
          },
        }),
      ).toBeNull();
    });
  });

  describe('annotations', () => {
    test('appends a point annotation as a ruleX with the palette-mapped stroke', async () => {
      const { engine, props } = await plotProps({
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': bucketedTable([0, 3_600_000], { v: [1, 2] }) },
            y: 'v',
            annotations: [
              {
                point: {
                  from: { '@expr/data_table': [{ deployed_at: 1_800_000 }] },
                  x: 'deployed_at',
                  color: { severity: { literal: 'info' } },
                },
              },
            ],
          },
        },
      });
      // Primary line + rule + top-anchored marker dot (the point annotation's default).
      expect(props.marks.map((m) => serializeMark(m).type)).toEqual(['lineY', 'ruleX', 'dot']);
      const rule = serializeMark(props.marks[1]!);
      expect(rule.options.x).toBe('deployed_at');
      expect(rule.options.stroke).toEqual({
        literal: 'var(--chakra-colors-chart-annotation_severity-info)',
      });
      expect(rule.table.numRows).toBe(1);
      engine.dispose();
    });

    test('pins an unfaceted marker to the top fy row, counting rows only an annotation names', async () => {
      const { engine, props } = await plotProps({
        '@block/plot': {
          line_y: {
            from: {
              '@expr/data_table': bucketedTable([0, 0], { service: ['web', 'worker'], v: [1, 2] }),
            },
            y: 'v',
            fy: 'service',
            annotations: [
              {
                point: {
                  from: { '@expr/data_table': [{ at: 1_800_000, service: 'api' }] },
                  x: 'at',
                  fy: 'service',
                },
              },
              { point: { from: { '@expr/data_table': [{ at: 1_800_000 }] }, x: 'at' } },
            ],
          },
        },
      });
      expect(props.marks.map((m) => serializeMark(m).type)).toEqual([
        'lineY',
        'ruleX',
        'dot',
        'ruleX',
        'dot',
      ]);
      const pinned = serializeMark(props.marks[4]!);
      expect((pinned.options as Record<string, unknown>).fy).toBe('__annotation_row');
      expect(pinned.table.getChild('__annotation_row').toArray()).toEqual(['api']);
      engine.dispose();
    });

    test('appends a threshold annotation without a `from`', async () => {
      const { engine, props } = await plotProps({
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': bucketedTable([0, 3_600_000], { v: [1, 2] }) },
            y: 'v',
            annotations: [
              { threshold: { at: { above: 100 }, color: { severity: { literal: 'warning' } } } },
            ],
          },
        },
      });
      expect(props.marks.map((m) => serializeMark(m).type)).toEqual(['lineY', 'ruleY']);
      const rule = serializeMark(props.marks[1]!);
      const ruleOptions = rule.options as Record<string, unknown>;
      expect(ruleOptions.y).toBe(100);
      expect(ruleOptions.stroke_dasharray).toBe('4 3');
      engine.dispose();
    });

    test('renders a threshold with a breach fill rect', async () => {
      const { engine, props } = await plotProps({
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': bucketedTable([0, 3_600_000], { v: [1, 2] }) },
            y: 'v',
            annotations: [
              {
                threshold: {
                  at: { above: 500 },
                  color: { severity: { literal: 'critical' } },
                  breach_opacity: 0.1,
                },
              },
            ],
          },
        },
      });
      expect(props.marks.map((m) => serializeMark(m).type)).toEqual(['lineY', 'ruleY', 'rect']);
      const rect = serializeMark(props.marks[2]!);
      const rectOptions = rect.options as Record<string, unknown>;
      expect(rectOptions).toMatchObject({ y1: 500, y2: 500, fill_opacity: 0.1 });
      expect(typeof (rectOptions as { render?: unknown }).render).toBe('function');
      engine.dispose();
    });

    test('appends annotations authored on `multi`', async () => {
      const { engine, props } = await plotProps({
        '@block/plot': {
          multi: {
            from: { '@expr/data_table': bucketedTable([0, 3_600_000], { v: [1, 2] }) },
            marks: [{ line_y: { y: 'v' } }],
            annotations: [{ threshold: { at: { above: 100 } } }],
          },
        },
      });
      expect(props.marks.map((m) => serializeMark(m).type)).toEqual(['lineY', 'ruleY']);
      engine.dispose();
    });
  });
});
