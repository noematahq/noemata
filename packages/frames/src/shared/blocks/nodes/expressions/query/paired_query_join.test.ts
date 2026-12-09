import { describe, expect, test } from 'vitest';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import {
  GRAIN_SERIES,
  GRAIN_WINDOW,
  isGrainType,
  isPairType,
  PAIR_BACKGROUND,
  PAIR_FOREGROUND,
} from '@noemata/table/pair.ts';
import { joinPairedQuery, type PairedQueryResult } from './paired_query_join.ts';

function result(
  shifted: boolean,
  table: Table,
  grain: 'rows' | 'window' = 'rows',
): PairedQueryResult {
  return {
    step: { shifted, grain, query: { '@expr/query': { from: 't', select: 'Metric' } } },
    table,
  };
}

/** Every column as a plain array, so a diff reads as the whole shape. */
function serialize(table: Table): Record<string, unknown[]> {
  return Object.fromEntries(table.names.map((name) => [name, [...table.getChild(name)]]));
}

const MINUTE = 60_000;
const BUCKET = '_time_bucket';

/** One side of a pair: the buckets a query returned, over the window it ran on. */
function bucketedSide(
  window: { start: number; end: number },
  buckets: number[],
  latency: number[],
): Table {
  return Table.fromArrays(
    { [BUCKET]: buckets, Latency: latency },
    { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
  ).withTimeContext({
    window,
    effective: window,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 1, unit: 'minutes' } },
  });
}

describe('joinPairedQuery', () => {
  // Without a background a paired query is an ordinary query: no struct,
  // nothing for a consumer to unpack.
  test('no background leaves the table untouched', () => {
    const joined = joinPairedQuery(
      [result(false, Table.fromArrays({ Latency: [90, 110] }))],
      ['Latency'],
    );
    expect(serialize(joined)).toEqual({ Latency: [90, 110] });
    expect(isPairType(joined.getChild('Latency').type)).toBe(false);
  });

  test('a shifted background packs into the metric’s own name', () => {
    const joined = joinPairedQuery(
      [
        result(false, Table.fromArrays({ Latency: [90, 110] })),
        result(true, Table.fromArrays({ Latency: [70, 95] })),
      ],
      ['Latency'],
    );
    expect(joined.names).toEqual(['Latency']);
    expect(serialize(joined)).toEqual({
      Latency: [
        { [PAIR_FOREGROUND]: 90, [PAIR_BACKGROUND]: 70 },
        { [PAIR_FOREGROUND]: 110, [PAIR_BACKGROUND]: 95 },
      ],
    });
    expect(isPairType(joined.getChild('Latency').type)).toBe(true);
  });

  // A same-window background arrives under an internal alias, which must not
  // survive into the emitted table.
  test('a same-window background is folded in and its internal alias dropped', () => {
    const joined = joinPairedQuery(
      [result(false, Table.fromArrays({ Errors: [1, 2], Errors__background: [4, 6] }))],
      ['Errors'],
    );
    expect(joined.names).toEqual(['Errors']);
    expect(serialize(joined)).toEqual({
      Errors: [
        { [PAIR_FOREGROUND]: 1, [PAIR_BACKGROUND]: 4 },
        { [PAIR_FOREGROUND]: 2, [PAIR_BACKGROUND]: 6 },
      ],
    });
    expect(isPairType(joined.getChild('Errors').type)).toBe(true);
  });

  // The window grain folds into the metric's own column: it becomes a
  // `{ window, series }` struct, `window` constant across rows and `series` the
  // per-bucket value. No extra column, and the name stays `Latency`.
  test('a window grain folds into the metric column as { window, series }', () => {
    const joined = joinPairedQuery(
      [
        result(false, Table.fromArrays({ _ts: [1, 2], Latency: [90, 110] })),
        result(false, Table.fromArrays({ Latency: [100] }), 'window'),
      ],
      ['Latency'],
    );
    expect(joined.names).toEqual(['_ts', 'Latency']);
    expect(serialize(joined)).toEqual({
      _ts: [1, 2],
      Latency: [
        { [GRAIN_WINDOW]: 100, [GRAIN_SERIES]: 90 },
        { [GRAIN_WINDOW]: 100, [GRAIN_SERIES]: 110 },
      ],
    });
    expect(isGrainType(joined.getChild('Latency').type)).toBe(true);
  });

  // Each grain pairs against its own shifted twin, so the folded struct nests
  // grain outside, pair inside: `{ window: {fg,bg}, series: {fg,bg} }`.
  test('both grains carry their own foreground/background pair', () => {
    const joined = joinPairedQuery(
      [
        result(false, Table.fromArrays({ Latency: [90, 110] })),
        result(true, Table.fromArrays({ Latency: [70, 95] })),
        result(false, Table.fromArrays({ Latency: [100] }), 'window'),
        result(true, Table.fromArrays({ Latency: [80] }), 'window'),
      ],
      ['Latency'],
    );
    expect(serialize(joined).Latency).toEqual([
      {
        [GRAIN_WINDOW]: { [PAIR_FOREGROUND]: 100, [PAIR_BACKGROUND]: 80 },
        [GRAIN_SERIES]: { [PAIR_FOREGROUND]: 90, [PAIR_BACKGROUND]: 70 },
      },
      {
        [GRAIN_WINDOW]: { [PAIR_FOREGROUND]: 100, [PAIR_BACKGROUND]: 80 },
        [GRAIN_SERIES]: { [PAIR_FOREGROUND]: 110, [PAIR_BACKGROUND]: 95 },
      },
    ]);
  });

  test('system columns keep their place and their order', () => {
    const joined = joinPairedQuery(
      [
        result(false, Table.fromArrays({ _ts: [1, 2], Latency: [90, 110] })),
        result(true, Table.fromArrays({ _ts: [1, 2], Latency: [70, 95] })),
      ],
      ['Latency'],
    );
    expect(joined.names).toEqual(['_ts', 'Latency']);
  });

  // A shifted window can come back short when it has no rows in a trailing
  // bucket; padding keeps the pair aligned rather than shifting later
  // buckets up against the wrong background.
  test('a short background pads with null rather than misaligning', () => {
    const joined = joinPairedQuery(
      [
        result(false, Table.fromArrays({ Latency: [90, 110, 120] })),
        result(true, Table.fromArrays({ Latency: [70] })),
      ],
      ['Latency'],
    );
    expect(serialize(joined).Latency).toEqual([
      { [PAIR_FOREGROUND]: 90, [PAIR_BACKGROUND]: 70 },
      { [PAIR_FOREGROUND]: 110, [PAIR_BACKGROUND]: null },
      { [PAIR_FOREGROUND]: 120, [PAIR_BACKGROUND]: null },
    ]);
  });

  test('several metrics each pair independently', () => {
    const joined = joinPairedQuery(
      [
        result(false, Table.fromArrays({ Cost: [5], Tokens: [50] })),
        result(true, Table.fromArrays({ Cost: [4], Tokens: [40] })),
      ],
      ['Cost', 'Tokens'],
    );
    expect(serialize(joined)).toEqual({
      Cost: [{ [PAIR_FOREGROUND]: 5, [PAIR_BACKGROUND]: 4 }],
      Tokens: [{ [PAIR_FOREGROUND]: 50, [PAIR_BACKGROUND]: 40 }],
    });
  });

  test('two bucketed windows pair bucket for bucket, however sparse each is', () => {
    // The two queries found data in different buckets, so zipping what they
    // returned would read the earlier window's third bucket against the
    // current window's second. Each side completes its own grid first.
    const joined = joinPairedQuery(
      [
        result(false, bucketedSide({ start: 3 * MINUTE, end: 6 * MINUTE }, [3 * MINUTE], [110])),
        result(true, bucketedSide({ start: 0, end: 3 * MINUTE }, [2 * MINUTE], [70])),
      ],
      ['Latency'],
    );

    expect(serialize(joined)).toEqual({
      [BUCKET]: [3 * MINUTE, 4 * MINUTE, 5 * MINUTE],
      Latency: [
        { [PAIR_FOREGROUND]: 110, [PAIR_BACKGROUND]: null },
        { [PAIR_FOREGROUND]: null, [PAIR_BACKGROUND]: null },
        { [PAIR_FOREGROUND]: null, [PAIR_BACKGROUND]: 70 },
      ],
    });
  });
});
