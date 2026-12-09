import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { ElementMark } from './marks/mark.ts';
import { orderMarkTable } from './plot_row_order.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 4, 15);

/**
 * The (day × series) grid in a scrambled row order — what a `GROUP BY` with no
 * `ORDER BY` hands back. Days interleave and the series order differs per day.
 */
const SCRAMBLED = Table.fromDocuments(
  (
    [
      ['beta', 1],
      ['alpha', 2],
      ['gamma', 0],
      ['beta', 2],
      ['alpha', 0],
      ['gamma', 1],
    ] as const
  ).map(([Family, day]) => ({ Day: new Date(T0 + day * DAY), Family, Cost: 1 })),
);

/** `<day index>/<series>` per row, in row order — the property under test. */
function rowOrder(table: Table): string[] {
  return table.toRecords().map((row) => `${(Number(row.Day) - T0) / DAY}/${String(row.Family)}`);
}

function order(mark: object, colorDomain?: string[], table = SCRAMBLED): string[] {
  return rowOrder(orderMarkTable(table, mark as ElementMark, colorDomain));
}

describe('orderMarkTable', () => {
  test('sorts a stacked path mark by domain, then series', () => {
    expect(order({ areaY: { x: 'Day', y: 'Cost', fill: 'Family' } })).toEqual([
      '0/alpha',
      '0/gamma',
      '1/beta',
      '1/gamma',
      '2/alpha',
      '2/beta',
    ]);
  });

  test('sorts a path mark with no series by its domain alone', () => {
    // Same days, original relative order within each — `orderby` is stable.
    expect(order({ lineY: { x: 'Day', y: 'Cost', stroke: { literal: 'red' } } })).toEqual([
      '0/gamma',
      '0/alpha',
      '1/beta',
      '1/gamma',
      '2/alpha',
      '2/beta',
    ]);
  });

  test('sorts a stacked bar by series alone — its layer order, not its draw order', () => {
    // A bar draws each row independently, so only the within-day series order
    // matters; sorting globally by series gives every day the same one. Days
    // keep their original relative order within a series — `orderby` is stable.
    expect(order({ barY: { x: 'Day', y: 'Cost', fill: 'Family' } })).toEqual([
      '2/alpha',
      '0/alpha',
      '1/beta',
      '2/beta',
      '0/gamma',
      '1/gamma',
    ]);
  });

  test('reads the series from `z` ahead of `fill`', () => {
    expect(order({ areaY: { x: 'Day', y: 'Cost', z: 'Family', fill: 'Cost' } })).toEqual(
      order({ areaY: { x: 'Day', y: 'Cost', fill: 'Family' } }),
    );
  });

  test('leaves a mark that neither paths nor stacks untouched', () => {
    expect(order({ dot: { x: 'Day', y: 'Cost', fill: 'Family' } })).toEqual(rowOrder(SCRAMBLED));
    expect(order({ cell: { x: 'Day', y: 'Family', fill: 'Cost' } })).toEqual(rowOrder(SCRAMBLED));
  });

  test('skips a channel naming a column the table lacks', () => {
    expect(order({ areaY: { x: 'Missing', y: 'Cost', fill: 'Family' } })).toEqual(
      order({ barY: { x: 'Day', y: 'Cost', fill: 'Family' } }),
    );
  });

  test('returns the same table when it already sorts that way', () => {
    const sorted = orderMarkTable(SCRAMBLED, {
      areaY: { x: 'Day', fill: 'Family' },
    } as ElementMark);
    expect(orderMarkTable(sorted, { areaY: { x: 'Day', fill: 'Family' } } as ElementMark)).toBe(
      sorted,
    );
  });

  test('layers by the colour domain, not by the series collation', () => {
    // The legend reads gamma → beta → alpha, so the stack has to as well.
    expect(
      order({ areaY: { x: 'Day', y: 'Cost', fill: 'Family' } }, ['gamma', 'beta', 'alpha']),
    ).toEqual(['0/gamma', '0/alpha', '1/gamma', '1/beta', '2/beta', '2/alpha']);
  });

  test('leaves the domain axis to its own order', () => {
    // A colour domain ranks the series; days still run left to right.
    const days = order({ areaY: { x: 'Day', y: 'Cost', fill: 'Family' } }, ['gamma', 'alpha']).map(
      (row) => row.split('/')[0],
    );
    expect(days).toEqual(['0', '0', '1', '1', '2', '2']);
  });

  test('trails a series the colour domain omits', () => {
    expect(order({ areaY: { x: 'Day', y: 'Cost', fill: 'Family' } }, ['gamma'])).toEqual([
      '0/gamma',
      '0/alpha',
      '1/gamma',
      '1/beta',
      '2/alpha',
      '2/beta',
    ]);
  });
});
