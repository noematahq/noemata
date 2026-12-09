import { describe, expect, test } from 'vitest';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { pairColumn } from '@noemata/table/pair.ts';
import { Table } from '@noemata/table/table.ts';
import { TIME_BUCKET, TIMESTAMP } from '../../../../db/frame_runtime.ts';
import { runBoundInMemoryPlan } from '../../../../db/in_memory_executor.ts';
import { InMemoryParameterTypeError } from '../../../../db/in_memory_parameter_type_error.ts';
import { ChangesPlan, type ChangesOptions } from './changes.ts';

/** Plans and runs change detection on this thread. */
function changes(from: Table, options: ChangesOptions): Table {
  const { plan, tables, parameters, annotate } = new ChangesPlan().plan(from, options);
  return annotate(runBoundInMemoryPlan(plan, tables, parameters));
}

/** A two-series table where `a` steps 0→8 at t=50 and `b` stays flat. */
function twoSeries(): Table {
  const rows: Record<string, unknown>[] = [];
  for (let t = 0; t < 100; t += 1) {
    rows.push({ [TIME_BUCKET]: t * 1000, service: 'a', requests: t < 50 ? 0 : 8 });
    rows.push({ [TIME_BUCKET]: t * 1000, service: 'b', requests: 3 });
  }
  return Table.fromDocuments(rows);
}

/** The rows carrying an annotation, rounded for stable diffs. */
function annotated(table: Table, kindColumn = 'kind'): Record<string, unknown>[] {
  return [...table]
    .filter((row) => row[kindColumn] !== null)
    .map((row) => {
      const out = { ...row };
      for (const key of ['magnitude', 'value_before', 'value_after']) {
        if (typeof out[key] === 'number') {
          out[key] = Math.round((out[key] as number) * 100) / 100 + 0;
        }
      }
      return out;
    });
}

describe('changes', () => {
  test('passes every row through and annotates the one a change lands on', () => {
    const result = changes(twoSeries(), { value: 'requests', by: ['service'] });
    expect(result.numRows).toBe(200);
    expect(result.names).toEqual([
      TIME_BUCKET,
      'service',
      'requests',
      'kind',
      'direction',
      'magnitude',
      'severity',
      'provisional',
      'value_before',
      'value_after',
    ]);
    expect(annotated(result)).toEqual([
      {
        [TIME_BUCKET]: 50000,
        service: 'a',
        requests: 8,
        kind: 'step',
        direction: 'up',
        magnitude: 2,
        severity: 'warning',
        provisional: false,
        value_before: 0,
        value_after: 8,
      },
    ]);
  });

  test('keeps the input row order across several annotated series', () => {
    const rows: Record<string, unknown>[] = [];
    for (let t = 0; t < 100; t += 1) {
      rows.push({ [TIMESTAMP]: t, service: 'a', requests: t < 30 ? 0 : 5 });
      rows.push({ [TIMESTAMP]: t, service: 'b', requests: t < 70 ? 0 : 5 });
    }
    const result = changes(Table.fromDocuments(rows), {
      value: 'requests',
      by: ['service'],
    });
    expect(result.numRows).toBe(200);
    expect(result.getChild(TIMESTAMP).toArray()).toEqual(
      Table.fromDocuments(rows).getChild(TIMESTAMP).toArray(),
    );
    expect(annotated(result).map((row) => ({ at: row[TIMESTAMP], service: row.service }))).toEqual([
      { at: 30, service: 'a' },
      { at: 70, service: 'b' },
    ]);
  });

  test('rows with a null value cell pass through but carry no change', () => {
    const rows: Record<string, unknown>[] = [];
    for (let t = 0; t < 100; t += 1) {
      rows.push({ [TIME_BUCKET]: t, requests: t % 10 === 3 ? null : t < 50 ? 0 : 8 });
    }
    const result = changes(Table.fromDocuments(rows), { value: 'requests' });
    expect(result.numRows).toBe(100);
    const marked = annotated(result);
    expect(marked).toHaveLength(1);
    expect(marked[0].kind).toBe('step');
  });

  test('a stationary series appends all-null annotation columns', () => {
    const rows = Array.from({ length: 50 }, (_, t) => ({ [TIME_BUCKET]: t, requests: 3 }));
    const result = changes(Table.fromDocuments(rows), { value: 'requests' });
    expect(result.numRows).toBe(50);
    expect(result.names).toEqual([
      TIME_BUCKET,
      'requests',
      'kind',
      'direction',
      'magnitude',
      'severity',
      'provisional',
      'value_before',
      'value_after',
    ]);
    expect(annotated(result)).toEqual([]);
  });

  test('the axis the time context names wins over the probed defaults', () => {
    const rows: Record<string, unknown>[] = [];
    for (let t = 0; t < 100; t += 1) {
      rows.push({
        bucket: t * 1000 + 7,
        [TIME_BUCKET]: t * 1000,
        requests: t < 50 ? 0 : 8,
      });
    }
    const time: TimeContext = {
      window: { start: 0, end: 100_000 },
      effective: { start: 0, end: 100_000 },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: 'bucket', interval: { value: 1, unit: 'seconds' } },
    };
    const result = changes(Table.fromDocuments(rows).withTimeContext(time), {
      value: 'requests',
    });
    expect(annotated(result).map((row) => row.bucket)).toEqual([50007]);
    // The context rides the output with its pointer intact, so downstream
    // time consumers place the change rows the way they place the series.
    expect(result.meta.time?.buckets?.column).toBe('bucket');
  });

  test('provisional is live uncertainty: settled windows demote it, live ones keep it', () => {
    const interval = 60_000;
    const build = (endMs: number): Table => {
      const start = endMs - 60 * interval;
      const rows = Array.from({ length: 60 }, (_, t) => ({
        [TIME_BUCKET]: start + t * interval,
        requests: (t < 55 ? 0 : 8) + (t % 7) * 0.01,
      }));
      const time: TimeContext = {
        window: { start, end: endMs },
        effective: { start, end: endMs },
        shiftMs: 0,
        timezone: 'UTC',
        buckets: {
          column: TIME_BUCKET,
          interval: { value: 1, unit: 'minutes' },
        },
      };
      return Table.fromDocuments(rows).withTimeContext(time);
    };
    // The step holds only the last five points: truncated evidence, and the
    // missing buckets are still in the future — provisional.
    const live = annotated(changes(build(Date.now()), { value: 'requests' }));
    expect(live.map((row) => row.provisional)).toEqual([true]);
    // The same shape a day ago: the evidence it lacked has long since been
    // measurable, so the truncation is the window crop, not the wall clock.
    const settled = annotated(changes(build(Date.now() - 24 * 3_600_000), { value: 'requests' }));
    expect(settled.map((row) => row.provisional)).toEqual([false]);
  });

  test('keeps the plan while the changes operation is unchanged', () => {
    const plans = new ChangesPlan();
    const options: ChangesOptions = { value: 'requests', by: ['service'], minSegmentSize: 6 };
    const kept = plans.plan(twoSeries(), { ...options, now: 1 });
    // Another source table with the same columns, and another settling instant.
    const again = plans.plan(twoSeries(), { ...options, now: 2 });
    expect(again.plan).toBe(kept.plan);
    expect(again.parameters).toEqual([2]);
    // The plan reads the series table by position, so a source with another
    // value column name and another column order shares the plan.
    const series = kept.tables.get('series')!;
    const renamed = Table.fromColumns([
      ['service', series.getChild('service')],
      ['region', series.getChild('service')],
      [TIME_BUCKET, series.getChild(TIME_BUCKET)],
      ['errors', series.getChild('requests')],
    ]);
    const reused = plans.plan(renamed, { ...options, value: 'errors' });
    expect(reused.plan).toBe(kept.plan);
    expect(
      reused
        .annotate(runBoundInMemoryPlan(reused.plan, reused.tables, reused.parameters))
        .toRecords(),
    ).toEqual(changes(renamed, { ...options, value: 'errors' }).toRecords());

    const variants: [string, Table, ChangesOptions][] = [
      ['detector option', twoSeries(), { ...options, minSegmentSize: 8 }],
      ['kinds', twoSeries(), { ...options, kinds: ['step'] }],
      ['by', twoSeries(), { ...options, by: [] }],
      ['output names', twoSeries(), { ...options, as: { kind: 'change_kind' } }],
      // The table's own time axis enables the settling instant.
      [
        'time axis',
        twoSeries().withTimeContext({
          window: { start: 0, end: 100_000 },
          effective: { start: 0, end: 100_000 },
          shiftMs: 0,
          timezone: 'UTC',
          buckets: { column: TIME_BUCKET, interval: { value: 1, unit: 'seconds' } },
        }),
        options,
      ],
    ];
    for (const [name, table, changed] of variants) {
      const planned = plans.plan(table, changed);
      expect(planned.plan, name).not.toBe(kept.plan);
      expect(plans.plan(table, changed).plan, name).toBe(planned.plan);
    }
    // Equal instructions publish the same storage after the kept plan changed.
    expect(plans.plan(twoSeries(), options).plan).toBe(kept.plan);
  });

  test('now replaces the wall clock as the settling instant', () => {
    const interval = 60_000;
    const end = Date.UTC(2024, 0, 1, 12);
    const start = end - 60 * interval;
    const rows = Array.from({ length: 60 }, (_, t) => ({
      [TIME_BUCKET]: start + t * interval,
      requests: (t < 55 ? 0 : 8) + (t % 7) * 0.01,
    }));
    const time: TimeContext = {
      window: { start, end },
      effective: { start, end },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: TIME_BUCKET, interval: { value: 1, unit: 'minutes' } },
    };
    const table = Table.fromDocuments(rows).withTimeContext(time);
    const { plan, tables, annotate } = new ChangesPlan().plan(table, {
      value: 'requests',
      now: end,
    });
    // Every execution runs through the plan's one inline program.
    const at = (now: number) =>
      annotated(annotate(runBoundInMemoryPlan(plan, tables, [now]))).map((row) => row.provisional);
    // Judged at the window's end, the evidence after the step is still
    // arriving; judged a day later it has all been measurable.
    expect(at(end)).toEqual([true]);
    expect(at(end + 24 * 3_600_000)).toEqual([false]);
    expect(() => runBoundInMemoryPlan(plan, tables, [])).toThrow('parameter 0');
    expect(() => runBoundInMemoryPlan(plan, tables, ['later'])).toThrow(InMemoryParameterTypeError);
    expect(at(end)).toEqual([true]);
  });

  test('a paired value column detects on its foreground', () => {
    const parts = Table.fromArrays({
      bucket: Array.from({ length: 100 }, (_, t) => t * 1000),
      fg: Array.from({ length: 100 }, (_, t) => (t < 50 ? 2 : 12)),
      bg: Array.from({ length: 100 }, () => 2),
    });
    const paired = Table.fromColumns([
      [TIME_BUCKET, parts.getChild('bucket')],
      ['requests', pairColumn(parts.getChild('fg'), parts.getChild('bg'))],
    ]);
    const marked = annotated(changes(paired, { value: 'requests' }));
    // One step on the foreground; the flat background contributes nothing,
    // and the levels are foreground readings.
    expect(marked.map((row) => [row.kind, row.value_before, row.value_after])).toEqual([
      ['step', 2, 12],
    ]);
  });

  test('off the time axis the edge-truncation flag stands as detected', () => {
    const rows = Array.from({ length: 60 }, (_, t) => ({
      [TIME_BUCKET]: t,
      requests: (t < 55 ? 0 : 8) + (t % 7) * 0.01,
    }));
    const result = annotated(changes(Table.fromDocuments(rows), { value: 'requests' }));
    expect(result.map((row) => row.provisional)).toEqual([true]);
  });

  test('as renames the appended columns', () => {
    const result = changes(twoSeries(), {
      value: 'requests',
      by: ['service'],
      as: { kind: 'change_kind', magnitude: 'change_size' },
    });
    expect(result.names.slice(3)).toEqual([
      'change_kind',
      'direction',
      'change_size',
      'severity',
      'provisional',
      'value_before',
      'value_after',
    ]);
    const marked = annotated(result, 'change_kind');
    expect(marked).toHaveLength(1);
    expect(marked[0].change_kind).toBe('step');
    expect(marked[0].change_size).toBeCloseTo(2, 1);
  });

  test('detects on a codec value column and emits plain numeric levels', () => {
    const size = 100;
    const bucket: number[] = new Array(size);
    const requests: number[] = new Array(size);
    for (let t = 0; t < size; t += 1) {
      bucket[t] = t;
      requests[t] = t < 50 ? 0 : 8;
    }
    const table = Table.fromArrays(
      { [TIME_BUCKET]: bucket, requests },
      {
        columnMeta: {
          requests: { codec: 'json', format: 'bytes' },
        },
      },
    );
    const result = changes(table, { value: 'requests' });
    const marked = annotated(result);
    expect(marked).toHaveLength(1);
    expect(marked[0].value_after).toBeCloseTo(8, 6);
    expect(result.getChild('value_after').meta).toEqual({ format: 'bytes' });
  });

  test('propagates the value column meta onto the before/after levels', () => {
    const table = twoSeries().withColumnMeta({
      requests: { format: 'bytes' },
      [TIME_BUCKET]: { label: 'Bucket' },
    });
    const result = changes(table, { value: 'requests', by: ['service'] });
    expect(result.getChild('value_before').meta).toEqual({ format: 'bytes' });
    expect(result.getChild('value_after').meta).toEqual({ format: 'bytes' });
    expect(result.getChild(TIME_BUCKET).meta).toEqual({ label: 'Bucket' });
  });

  test('throws for an unknown value or along column', () => {
    expect(() => changes(twoSeries(), { value: 'nope' })).toThrow('no column named "nope"');
    expect(() => changes(twoSeries(), { value: 'requests', along: 'nope' })).toThrow(
      'no column named "nope"',
    );
  });

  test('throws when no time column exists to default along to', () => {
    const table = Table.fromDocuments([{ x: 1, requests: 2 }]);
    expect(() => changes(table, { value: 'requests' })).toThrow('set `along`');
  });

  test('throws for a non-numeric value column', () => {
    const rows = Array.from({ length: 10 }, (_, t) => ({ [TIME_BUCKET]: t, requests: 'high' }));
    expect(() => changes(Table.fromDocuments(rows), { value: 'requests' })).toThrow(
      'must be numeric',
    );
  });

  test('throws when a source column uses an appended name, unless as renames it', () => {
    const rows = Array.from({ length: 10 }, (_, t) => ({
      [TIME_BUCKET]: t,
      kind: 'a',
      requests: t,
    }));
    expect(() => changes(Table.fromDocuments(rows), { value: 'requests' })).toThrow(
      'rename the appended column via `as`',
    );
    const renamed = changes(Table.fromDocuments(rows), {
      value: 'requests',
      as: { kind: 'change_kind' },
    });
    expect(renamed.names).toContain('kind');
    expect(renamed.names).toContain('change_kind');
  });

  test('throws when as maps two annotation columns to one name', () => {
    expect(() =>
      changes(twoSeries(), {
        value: 'requests',
        by: ['service'],
        as: { kind: 'x', direction: 'x' },
      }),
    ).toThrow('maps two appended columns');
  });

  test('refuses a series longer than the point limit', () => {
    const size = 10_001;
    const bucket = new Array<number>(size);
    const requests = new Array<number>(size);
    for (let t = 0; t < size; t += 1) {
      bucket[t] = t;
      requests[t] = t % 7;
    }
    const table = Table.fromArrays({ [TIME_BUCKET]: bucket, requests });
    expect(() => changes(table, { value: 'requests' })).toThrow('over the 10000 limit');
  });
});
