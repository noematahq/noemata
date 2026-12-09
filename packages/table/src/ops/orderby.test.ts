import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { orderbyTable } from '@noemata/table/ops/orderby.ts';

describe('orderbyTable', () => {
  test('sorts ascending by a single key', () => {
    const t = Table.fromArrays({ x: [3, 1, 2] });
    expect([...orderbyTable(t, ['x'])]).toEqual([{ x: 1 }, { x: 2 }, { x: 3 }]);
  });

  test('descending direction', () => {
    const t = Table.fromArrays({ x: [3, 1, 2] });
    expect([...orderbyTable(t, [{ column: 'x', direction: 'desc' }])]).toEqual([
      { x: 3 },
      { x: 2 },
      { x: 1 },
    ]);
  });

  test('multi-key with tie-break on the second column', () => {
    const t = Table.fromArrays({ g: ['a', 'a', 'b'], x: [2, 1, 1] });
    const out = orderbyTable(t, ['g', 'x']);
    expect([...out]).toEqual([
      { g: 'a', x: 1 },
      { g: 'a', x: 2 },
      { g: 'b', x: 1 },
    ]);
  });

  test('SQL-style NULLS LAST default for ascending', () => {
    const t = Table.fromArrays({ x: [3, null, 1, null, 2] });
    expect([...orderbyTable(t, ['x'])]).toEqual([
      { x: 1 },
      { x: 2 },
      { x: 3 },
      { x: null },
      { x: null },
    ]);
  });

  test('NULLS LAST default for descending too (matching ClickHouse / DuckDB / Doris)', () => {
    // The SQL-standard default is NULLS FIRST on DESC, but none of the
    // databases Noemata targets actually use that — they all default to
    // NULLS LAST in both directions. `Table.orderby` follows the
    // databases so the in-memory and remote paths produce identical
    // row orders. Callers that explicitly want NULLS FIRST opt in via
    // the `nulls` field.
    const t = Table.fromArrays({ x: [3, null, 1, null, 2] });
    expect([...orderbyTable(t, [{ column: 'x', direction: 'desc' }])]).toEqual([
      { x: 3 },
      { x: 2 },
      { x: 1 },
      { x: null },
      { x: null },
    ]);
  });

  test('NaN sorts to the end on ASC, to the start on DESC (ClickHouse-aligned)', () => {
    const t = Table.fromArrays({ v: [1.0, NaN, 2.0, NaN, 0.5] });
    const asc = [...orderbyTable(t, ['v'])].map((r) => r.v);
    expect(asc.slice(0, 3)).toEqual([0.5, 1.0, 2.0]);
    expect(asc.slice(3).every((x) => Number.isNaN(x as number))).toBe(true);

    const desc = [...orderbyTable(t, [{ column: 'v', direction: 'desc' }])].map((r) => r.v);
    expect(desc.slice(0, 2).every((x) => Number.isNaN(x as number))).toBe(true);
    expect(desc.slice(2)).toEqual([2.0, 1.0, 0.5]);
  });

  test('explicit nulls placement overrides default', () => {
    const t = Table.fromArrays({ x: [1, null, 2] });
    expect([...orderbyTable(t, [{ column: 'x', direction: 'asc', nulls: 'first' }])]).toEqual([
      { x: null },
      { x: 1 },
      { x: 2 },
    ]);
  });

  test('ranks by an explicit value order rather than by collation', () => {
    const t = Table.fromArrays({ s: ['info', 'fatal', 'warn', 'error'] });
    const out = orderbyTable(t, [{ column: 's', values: ['fatal', 'error', 'warn', 'info'] }]);
    expect([...out].map((row) => row.s)).toEqual(['fatal', 'error', 'warn', 'info']);
  });

  test('sorts values the order omits after every value it lists', () => {
    const t = Table.fromArrays({ s: ['zeta', 'warn', 'alpha', 'fatal'] });
    const out = orderbyTable(t, [{ column: 's', values: ['fatal', 'warn'] }]);
    // Listed values in their given order, then the rest in their own.
    expect([...out].map((row) => row.s)).toEqual(['fatal', 'warn', 'alpha', 'zeta']);
  });

  test('a descending explicit order reverses the listed values', () => {
    const t = Table.fromArrays({ s: ['info', 'fatal', 'warn'] });
    const out = orderbyTable(t, [
      { column: 's', values: ['fatal', 'warn', 'info'], direction: 'desc' },
    ]);
    expect([...out].map((row) => row.s)).toEqual(['info', 'warn', 'fatal']);
  });

  test('matches an explicit order exactly — a string entry does not rank a number', () => {
    const t = Table.fromArrays({ s: [2, 1] });
    const out = orderbyTable(t, [{ column: 's', values: ['2', '1'] }]);
    // Neither value is in the (string-typed) order, so both fall through to
    // their natural order — the same rule Plot applies to a scale domain.
    expect([...out].map((row) => row.s)).toEqual([1, 2]);
  });

  test('stable: equal-key rows keep insertion order', () => {
    const t = Table.fromArrays({ g: ['a', 'a', 'a'], idx: [10, 20, 30] });
    const out = orderbyTable(t, ['g']);
    expect([...out].map((r) => r.idx)).toEqual([10, 20, 30]);
  });

  test('keeps the rows of a sorted table and declares its order once', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const sorted = orderbyTable(t, ['x']);
    expect({
      rows: sorted.toArrow() === t.toArrow(),
      ordering: sorted.ordering,
      again: orderbyTable(sorted, ['x']) === sorted,
    }).toEqual({
      rows: true,
      ordering: [{ column: 'x', direction: 'asc', nulls: 'last' }],
      again: true,
    });
  });

  test('orders strings with compareStrings and declares the order up to that key', () => {
    const t = Table.fromArrays({ g: [1, 1, 1, 1], s: ['b', null, 'c', 'a'] });
    const reversed = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
    const sorted = orderbyTable(t, [
      'g',
      { column: 's', direction: 'desc', compareStrings: reversed },
    ]);
    expect({
      values: [...sorted].map((row) => row.s),
      ordering: sorted.ordering,
    }).toEqual({
      values: ['a', 'b', 'c', null],
      ordering: [{ column: 'g', direction: 'asc', nulls: 'last' }],
    });
  });

  test('throws on unknown key column', () => {
    const t = Table.fromArrays({ x: [1] });
    expect(() => orderbyTable(t, ['missing'])).toThrow(/no column named "missing"/);
  });
});
