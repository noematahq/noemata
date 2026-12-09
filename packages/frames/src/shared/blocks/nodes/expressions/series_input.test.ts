import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { collectSeriesGroups, MAX_SERIES_POINTS } from './series_input.ts';

const EXPRESSION = '@expr/test';

function collect(table: Table, by?: readonly string[]) {
  return collectSeriesGroups(table, { value: 'value', along: 't', by, expression: EXPRESSION });
}

describe('collectSeriesGroups', () => {
  test('returns each series as typed arrays of rows, axis values and values', () => {
    const table = Table.fromDocuments([
      { t: 0, service: 'a', value: 1 },
      { t: 0, service: 'b', value: 10 },
      { t: 1, service: 'a', value: 2 },
      { t: 1, service: 'b', value: 20 },
    ]);

    expect(collect(table, ['service'])).toEqual([
      { key: ['a'], rows: Int32Array.of(0, 2), x: Float64Array.of(0, 1), y: Float64Array.of(1, 2) },
      {
        key: ['b'],
        rows: Int32Array.of(1, 3),
        x: Float64Array.of(0, 1),
        y: Float64Array.of(10, 20),
      },
    ]);
  });

  test('collects one series over every row when there is no `by`', () => {
    const table = Table.fromDocuments([
      { t: 0, value: 1 },
      { t: 1, value: 2 },
    ]);

    expect(collect(table)).toEqual([
      { key: [], rows: Int32Array.of(0, 1), x: Float64Array.of(0, 1), y: Float64Array.of(1, 2) },
    ]);
  });

  test('leaves out rows with a null or non-finite axis or value cell', () => {
    const table = Table.fromDocuments([
      { t: 0, value: 1 },
      { t: 1, value: null },
      { t: null, value: 3 },
      { t: 3, value: Number.NaN },
      { t: 4, value: Infinity },
      { t: 5, value: 6 },
    ]);

    expect(collect(table)).toEqual([
      { key: [], rows: Int32Array.of(0, 5), x: Float64Array.of(0, 5), y: Float64Array.of(1, 6) },
    ]);
  });

  test('sorts by axis and keeps source order between equal axis values', () => {
    const table = Table.fromDocuments([
      { t: 2, value: 1 },
      { t: 0, value: 2 },
      { t: 2, value: 3 },
      { t: 1, value: 4 },
      { t: 0, value: 5 },
    ]);

    expect(collect(table)).toEqual([
      {
        key: [],
        rows: Int32Array.of(1, 4, 3, 0, 2),
        x: Float64Array.of(0, 0, 1, 2, 2),
        y: Float64Array.of(2, 5, 4, 1, 3),
      },
    ]);
  });

  test('reads bigint cells as numbers', () => {
    const table = Table.fromArrays({ t: [0n, 1n], value: [7n, 8n] });

    expect(collect(table)).toEqual([
      { key: [], rows: Int32Array.of(0, 1), x: Float64Array.of(0, 1), y: Float64Array.of(7, 8) },
    ]);
  });

  test('refuses a series longer than the point limit', () => {
    const table = Table.fromArrays({
      t: Array.from({ length: MAX_SERIES_POINTS + 1 }, (_, index) => index),
      value: new Array<number>(MAX_SERIES_POINTS + 1).fill(1),
    });

    expect(() => collect(table)).toThrow(
      `${EXPRESSION}: a series has ${MAX_SERIES_POINTS + 1} points, over the ${MAX_SERIES_POINTS} limit`,
    );
  });

  test('refuses a non-numeric value column', () => {
    const table = Table.fromDocuments([{ t: 0, value: 'high' }]);

    expect(() => collect(table)).toThrow(`${EXPRESSION}: column "value" holds string values`);
  });
});
