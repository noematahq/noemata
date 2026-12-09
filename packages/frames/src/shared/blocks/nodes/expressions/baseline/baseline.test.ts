import { describe, expect, test } from 'vitest';
import { pairColumn } from '@noemata/table/pair.ts';
import { Table } from '@noemata/table/table.ts';
import { TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import { baseline } from './baseline.ts';

/** Deterministic small noise in [-0.5, 0.5). */
function noise(seed: number): (index: number) => number {
  return (index) => {
    let state = (seed + index * 2654435761) >>> 0;
    state = (state ^ (state >>> 13)) * 1274126177;
    return (((state >>> 0) % 1000) / 1000 - 0.5) * 1;
  };
}

function table(values: (number | null)[]): Table {
  return Table.fromDocuments(values.map((value, t) => ({ [TIME_BUCKET]: t * 1000, value })));
}

const APPENDED = ['expected', 'band_low', 'band_high', 'residual', 'model'];

describe('baseline', () => {
  test('level: expected is the median, the corridor is band × robust σ wide', () => {
    const wobble = noise(7);
    const result = baseline(table(Array.from({ length: 60 }, (_, t) => 10 + wobble(t))), {
      value: 'value',
      model: { level: {} },
    });
    expect(result.numRows).toBe(60);
    expect(result.names).toEqual([TIME_BUCKET, 'value', ...APPENDED]);
    const rows = [...result];
    expect(rows[0].model).toBe('level');
    expect(rows[0].expected).toBeCloseTo(10, 0);
    // Constant per series, and the corridor contains a typical point.
    expect(rows[10].expected).toBe(rows[50].expected);
    expect(rows[10].band_low).toBeLessThan(rows[10].value as number);
    expect(rows[10].band_high).toBeGreaterThan(rows[10].value as number);
    expect(rows[10].residual).toBeCloseTo(
      (rows[10].value as number) - (rows[10].expected as number),
      9,
    );
  });

  test('the default model finds a clean cycle and profiles it', () => {
    const values = Array.from({ length: 160 }, (_, t) => (t % 20 < 10 ? 2 : 12));
    const result = baseline(table(values), { value: 'value' });
    const rows = [...result];
    expect(rows[0].model).toBe('cycle');
    // The profile reproduces the wave: residuals vanish, on both phases.
    expect(rows[5].expected).toBeCloseTo(2, 6);
    expect(rows[15].expected).toBeCloseTo(12, 6);
    expect(rows[15].residual).toBeCloseTo(0, 6);
  });

  test('auto with nothing repeating falls back to level', () => {
    const wobble = noise(3);
    const result = baseline(table(Array.from({ length: 80 }, (_, t) => 5 + wobble(t))), {
      value: 'value',
    });
    expect([...result][0].model).toBe('level');
  });

  test('a named period is honored where auto would not fire, and refused without the data for it', () => {
    // Three cycles of a clean wave: below auto's four-cycle floor, enough
    // for a named period's two.
    const values = Array.from({ length: 60 }, (_, t) => (t % 20 < 10 ? 2 : 12));
    const named = baseline(table(values), { value: 'value', model: { cycle: { period: 20 } } });
    expect([...named][0].model).toBe('cycle');
    const auto = baseline(table(values), { value: 'value' });
    expect([...auto][0].model).toBe('level');
    const short = baseline(table(values.slice(0, 30)), {
      value: 'value',
      model: { cycle: { period: 20 } },
    });
    expect([...short][0].model).toBe('level');
  });

  test('trend: a transient spike neither tilts the line nor stays inside the corridor', () => {
    const wobble = noise(11);
    const values = Array.from({ length: 100 }, (_, t) => t * 0.5 + wobble(t) * 0.4);
    values[50] = 200;
    const result = baseline(table(values), { value: 'value', model: { trend: {} } });
    const rows = [...result];
    expect(rows[0].model).toBe('trend');
    // The line stays on the ramp at both ends despite the spike…
    expect(rows[0].expected).toBeCloseTo(0, 0);
    expect(rows[99].expected).toBeCloseTo(49.5, 0);
    // …and the spike sits far outside the corridor.
    expect(rows[50].residual).toBeGreaterThan(100);
    expect(rows[50].value as number).toBeGreaterThan(rows[50].band_high as number);
  });

  test('by fits each series its own model', () => {
    const rows: Record<string, unknown>[] = [];
    const wobble = noise(19);
    for (let t = 0; t < 160; t += 1) {
      rows.push({ [TIME_BUCKET]: t * 1000, series: 'wave', value: t % 20 < 10 ? 2 : 12 });
      rows.push({ [TIME_BUCKET]: t * 1000, series: 'flat', value: 5 + wobble(t) });
    }
    const result = baseline(Table.fromDocuments(rows), { value: 'value', by: ['series'] });
    const byModel = new Map<string, string>();
    for (const row of result) {
      byModel.set(row.series as string, row.model as string);
    }
    expect(Object.fromEntries([...byModel].sort())).toEqual({ flat: 'level', wave: 'cycle' });
  });

  test('rows with a null value pass through with null appended cells', () => {
    const values: (number | null)[] = Array.from({ length: 60 }, (_, t) =>
      t === 30 ? null : 10 + noise(23)(t),
    );
    const result = baseline(table(values), { value: 'value', model: { level: {} } });
    const rows = [...result];
    expect(result.numRows).toBe(60);
    expect(rows[30].expected).toBeNull();
    expect(rows[30].model).toBeNull();
    expect(rows[29].expected).not.toBeNull();
  });

  test('band 0 collapses the corridor onto the expectation', () => {
    const result = baseline(table(Array.from({ length: 30 }, (_, t) => 5 + noise(2)(t))), {
      value: 'value',
      model: { level: {} },
      band: 0,
    });
    const row = [...result][10];
    expect(row.band_low).toBe(row.expected);
    expect(row.band_high).toBe(row.expected);
  });

  test('as renames the appended columns, and collisions demand it', () => {
    const renamed = baseline(table([1, 2, 3, 4, 5, 6]), {
      value: 'value',
      model: { level: {} },
      as: { expected: 'typical', model: 'baseline_model' },
    });
    expect(renamed.names).toEqual([
      TIME_BUCKET,
      'value',
      'typical',
      'band_low',
      'band_high',
      'residual',
      'baseline_model',
    ]);
    const colliding = Table.fromDocuments(
      Array.from({ length: 6 }, (_, t) => ({ [TIME_BUCKET]: t, value: t, expected: 0 })),
    );
    expect(() => baseline(colliding, { value: 'value' })).toThrow(
      'rename the appended column via `as`',
    );
  });

  test('a paired value column models its foreground', () => {
    const parts = Table.fromArrays({
      bucket: Array.from({ length: 60 }, (_, t) => t * 1000),
      fg: Array.from({ length: 60 }, (_, t) => 10 + noise(13)(t)),
      bg: Array.from({ length: 60 }, () => 99),
    });
    const paired = Table.fromColumns([
      [TIME_BUCKET, parts.getChild('bucket')],
      ['requests', pairColumn(parts.getChild('fg'), parts.getChild('bg'))],
    ]);
    const result = baseline(paired, { value: 'requests', model: { level: {} } });
    // The expectation comes from the foreground, not the background's 99.
    expect([...result][0].expected).toBeCloseTo(10, 0);
  });

  test('the value column presentation meta rides the derived columns, not the model tag', () => {
    const source = table(Array.from({ length: 30 }, (_, t) => 5 + noise(5)(t))).withColumnMeta({
      value: { format: 'bytes' },
    });
    const result = baseline(source, { value: 'value', model: { level: {} } });
    expect(result.getChild('expected').meta).toEqual({ format: 'bytes' });
    expect(result.getChild('residual').meta).toEqual({ format: 'bytes' });
    expect(result.getChild('model').meta).toEqual({});
  });
});
