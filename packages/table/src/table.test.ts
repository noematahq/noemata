import { describe, it, expect, vi } from 'vitest';
import {
  Column as ArrowColumn,
  columnFromArray,
  dictionary,
  float64,
  int32,
  int64,
  tableFromArrays,
  tableFromColumns,
  tableToIPC,
  timestamp,
  TimeUnit,
  Type,
  union,
  UnionMode,
  utf8,
  type Batch,
  type Table as ArrowTable,
} from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { KeyText } from '@noemata/sql/key_text.ts';
import { Column } from '@noemata/table/column.ts';
import type { TableSource } from '@noemata/table/table_source.ts';
import { EMPTY_META, type ColumnMeta } from '@noemata/table/value_meta.ts';
import { deriveTable } from '@noemata/table/ops/derive.ts';

describe('Table', () => {
  it('finds a unique column name without changing or reserving table columns', () => {
    const table = Table.fromArrays({ error: [1], error_: [2], error___: [3] });
    expect({
      unused: table.uniqueColumnName('available'),
      collision: table.uniqueColumnName('error'),
      repeated: table.uniqueColumnName('error'),
      names: table.names,
    }).toEqual({
      unused: 'available',
      collision: 'error__',
      repeated: 'error__',
      names: ['error', 'error_', 'error___'],
    });
  });

  it('exposes the underlying Arrow table', () => {
    const arrow = tableFromArrays({
      id: [1, 2, 3],
      name: ['a', 'b', 'c'],
    });

    const table = Table.fromArrow(arrow);
    expect(table.toArrow()).toBe(arrow);
  });

  it('iterates over row objects', () => {
    const arrow = tableFromArrays({
      x: [10, 20],
      y: ['hello', 'world'],
    });

    const table = Table.fromArrow(arrow);
    const rows = [...table];

    expect(rows).toEqual([
      { x: 10, y: 'hello' },
      { x: 20, y: 'world' },
    ]);
  });

  it('works with for...of', () => {
    const arrow = tableFromArrays({ v: [1, 2, 3] });
    const table = Table.fromArrow(arrow);

    const values: number[] = [];
    for (const row of table) {
      values.push(row.v as number);
    }

    expect(values).toEqual([1, 2, 3]);
  });

  it('handles empty tables', () => {
    const arrow = tableFromArrays({ a: [], b: [] });
    const table = Table.fromArrow(arrow);

    expect([...table]).toEqual([]);
    expect(table.numRows).toBe(0);
  });

  it('supports instanceof check', () => {
    const arrow = tableFromArrays({ v: [1] });
    const table = Table.fromArrow(arrow);

    expect(table instanceof Table).toBe(true);
    expect({} instanceof Table).toBe(false);
  });

  describe('id', () => {
    it('distinguishes a transformed table from the one it came from', () => {
      // The ClickHouse query cache keys uploaded tables on this, so a transform
      // that changes the contents has to change the id with them.
      const table = Table.fromArrays({ a: [1, 2, 3] });
      expect(table.select(['a']).id).not.toBe(table.id);
      expect(table.withMeta({}).id).not.toBe(table.id);
    });
  });

  describe('column identity', () => {
    it('returns the same Column instance for repeated getChild', () => {
      const t = Table.fromArrays({ a: [1, 2], b: ['x', 'y'] });
      expect(t.getChild('a')).toBe(t.getChild('a'));
    });

    it('resolves getChildAt to the same instance as getChild', () => {
      const t = Table.fromArrays({ a: [1], b: [2] });
      expect(t.getChildAt(0)).toBe(t.getChild('a'));
    });

    it('preserves wrapper identity across withMeta', () => {
      const t = Table.fromArrays({ a: [1] });
      const a = t.getChild('a');
      expect(t.withMeta({ display: 'card' }).getChild('a')).toBe(a);
    });

    it('shares wrappers first read after metadata copies, without sharing changed column metadata', () => {
      const table = Table.fromArrays({ a: [1], b: [2] });
      const first = table.withMeta({ display: 'card' });
      const second = first.withOrdering([{ column: 'a', direction: 'asc', nulls: 'last' }]);
      const a = second.getChild('a');
      const b = table.getChild('b');
      const changed = first.withColumnMeta({ a: { label: 'Changed' } });
      expect({
        originalA: table.getChild('a') === a,
        copiedA: first.getChild('a') === a,
        copiedB: second.getChild('b') === b,
        changedA: changed.getChild('a') === a,
        changedB: changed.getChild('b') === b,
        originalMeta: a.meta,
        changedMeta: changed.getChild('a').meta,
      }).toEqual({
        originalA: true,
        copiedA: true,
        copiedB: true,
        changedA: false,
        changedB: true,
        originalMeta: {},
        changedMeta: { label: 'Changed' },
      });
    });

    it('keeps identity for untouched columns across withColumnMeta and re-wraps touched ones', () => {
      const t = Table.fromArrays({ a: [1], b: [2] });
      const a = t.getChild('a');
      const b = t.getChild('b');
      const next = t.withColumnMeta({ b: { format: 'bytes' } });
      expect(next.getChild('a')).toBe(a);
      expect(next.getChild('b')).not.toBe(b);
      expect(next.getChild('b').meta).toEqual({ format: 'bytes' });
    });

    it('preserves identity for existing columns across derive', () => {
      const t = Table.fromArrays({ a: [1, 2], b: ['x', 'y'] });
      const a = t.getChild('a');
      expect(t.derive({ c: { fn: (row) => (row.a as number) * 2 } }).getChild('a')).toBe(a);
    });

    it('preserves identity for non-replaced columns across map, re-wraps replaced ones', () => {
      const t = Table.fromArrays({ a: [1, 2], b: ['x', 'y'] });
      const a = t.getChild('a');
      const b = t.getChild('b');
      const out = t.map({ b: { fn: () => 'z' } });
      expect(out.getChild('a')).toBe(a);
      expect(out.getChild('b')).not.toBe(b);
    });

    it('preserves identity for existing columns across append', () => {
      const t = Table.fromArrays({ a: [1, 2] });
      const a = t.getChild('a');
      expect(t.append(['b', columnFromArray(['x', 'y'])]).getChild('a')).toBe(a);
    });
  });

  describe('factories', () => {
    it('fromArrays builds a table from plain column arrays', () => {
      const table = Table.fromArrays({ a: [1, 2], b: ['x', 'y'] });
      expect([...table]).toEqual([
        { a: 1, b: 'x' },
        { a: 2, b: 'y' },
      ]);
    });

    it('fromArrays permits partial explicit types', () => {
      const table = Table.fromArrays({ id: [1], name: ['a'] }, { types: { id: int32() } });
      expect(table.toRecords()).toEqual([{ id: 1, name: 'a' }]);
      expect(table.getChild('id').type).toMatchObject({ bitWidth: 32, signed: true });
      expect(table.getChild('name').type.typeId).toBe(Type.Utf8);
    });

    it('fromColumns builds a table from Column instances', () => {
      const table = Table.fromColumns([['id', Column.fromArray([1, 2], int32())]]);
      expect(table.toRecords()).toEqual([{ id: 1 }, { id: 2 }]);
      expect(table.getChild('id').type).toMatchObject({ bitWidth: 32, signed: true });
    });

    it('fromDocuments builds a table from row records', () => {
      const table = Table.fromDocuments([
        { id: 1, name: 'a' },
        { id: 2, name: 'b' },
      ]);
      expect([...table]).toEqual([
        { id: 1, name: 'a' },
        { id: 2, name: 'b' },
      ]);
    });
  });

  describe('arrow accessors', () => {
    it('exposes names, getChild, getChildAt', () => {
      const table = Table.fromArrays({ a: [1, 2], b: ['x', 'y'] });
      expect(table.names).toEqual(['a', 'b']);
      expect(Array.from(table.getChild('a'))).toEqual([1, 2]);
      expect(Array.from(table.getChildAt(1))).toEqual(['x', 'y']);
    });
  });

  describe('transformations', () => {
    const base = () => Table.fromArrays({ x: [1, 2, 3, 4], g: ['a', 'a', 'b', 'b'] });

    it('filter keeps rows matching the predicate', () => {
      const out = base().filter((row) => (row.x as number) > 2);
      expect([...out]).toEqual([
        { x: 3, g: 'b' },
        { x: 4, g: 'b' },
      ]);
    });

    it('select narrows columns', () => {
      const out = base().select(['x']);
      expect(out.names).toEqual(['x']);
    });

    it('drop removes the named columns', () => {
      const out = base().drop(['g']);
      expect(out.names).toEqual(['x']);
    });

    it('derive adds computed columns', () => {
      const out = base().derive({ x2: { fn: (row) => (row.x as number) * 2 } });
      expect([...out]).toEqual([
        { x: 1, g: 'a', x2: 2 },
        { x: 2, g: 'a', x2: 4 },
        { x: 3, g: 'b', x2: 6 },
        { x: 4, g: 'b', x2: 8 },
      ]);
    });

    it('rename renames columns', () => {
      const out = base().rename({ x: 'value' });
      expect(out.names).toEqual(['value', 'g']);
    });

    it('orderby sorts rows', () => {
      const out = Table.fromArrays({ x: [3, 1, 2] }).orderby(['x']);
      expect([...out]).toEqual([{ x: 1 }, { x: 2 }, { x: 3 }]);
    });

    it('slice limits rows', () => {
      const out = base().slice(1, 3);
      expect([...out]).toEqual([
        { x: 2, g: 'a' },
        { x: 3, g: 'b' },
      ]);
    });

    it('groupby + rollup aggregates (via ops modules)', async () => {
      const { groupbyTable } = await import('./ops/groupby.ts');
      const { rollupTable } = await import('./ops/rollup.ts');
      const { sum } = await import('./ops/aggregators.ts');
      const grouped = groupbyTable(base(), ['g']);
      const out = rollupTable(grouped, { total: { column: 'x', aggregator: sum } });
      expect([...out].sort((a, b) => (a.g as string).localeCompare(b.g as string))).toEqual([
        { g: 'a', total: 3 },
        { g: 'b', total: 7 },
      ]);
    });

    it('dedupe removes duplicate rows', () => {
      const out = Table.fromArrays({ x: [1, 1, 2, 2, 3] }).dedupe();
      expect([...out]).toEqual([{ x: 1 }, { x: 2 }, { x: 3 }]);
    });

    it('cross produces the cartesian product', () => {
      const a = Table.fromArrays({ a: [1, 2] });
      const b = Table.fromArrays({ b: ['x', 'y'] });
      const out = a.cross(b).orderby(['a', 'b']);
      expect([...out]).toEqual([
        { a: 1, b: 'x' },
        { a: 1, b: 'y' },
        { a: 2, b: 'x' },
        { a: 2, b: 'y' },
      ]);
    });

    it('joinLeft preserves left rows and fills unmatched right columns with null', () => {
      const left = Table.fromArrays({ k: [1, 2, 3] });
      const right = Table.fromArrays({ k: [1, 3], v: ['a', 'c'] });
      const out = left.joinLeft(right, [['k', 'k']]).orderby(['k']);
      expect([...out]).toEqual([
        { k: 1, v: 'a' },
        { k: 2, v: null },
        { k: 3, v: 'c' },
      ]);
    });
  });

  describe('column types', () => {
    it('captures Arrow column types at fromArrow', () => {
      const arrow = tableFromArrays({
        ts: [new Date('2024-01-01'), new Date('2024-01-02')],
        n: [1, 2],
      });
      const table = Table.fromArrow(arrow);
      // normalizeArrowDates upgrades Date(DAY) to Timestamp(MILLISECOND)
      const fields = table.fields();
      expect(fields.find((f) => f.name === 'ts')!.type.typeId).toBe(Type.Timestamp);
      expect(fields.find((f) => f.name === 'n')).toBeDefined();
    });

    it('preserves Arrow column types through transformations', () => {
      const arrow = tableFromArrays({
        ts: [new Date('2024-01-01'), new Date('2024-01-02'), new Date('2024-01-03')],
        x: [10, 20, 30],
      });
      const filtered = Table.fromArrow(arrow).filter((row) => (row.x as number) > 10);
      const tsField = filtered.fields().find((f) => f.name === 'ts')!;
      expect(tsField.type.typeId).toBe(Type.Timestamp);
    });

    it('merges types from both sides on cross/joinLeft', () => {
      const a = Table.fromArrow(tableFromArrays({ ts: [new Date('2024-01-01')], k: [1] }));
      const b = Table.fromArrays({ v: ['x'] });
      const out = a.cross(b);
      const fields = out.fields();
      expect(fields.find((f) => f.name === 'ts')!.type.typeId).toBe(Type.Timestamp);
      expect(fields.find((f) => f.name === 'v')).toBeDefined();
    });

    it('infers string columns as plain Utf8, not Dictionary', () => {
      // Flechette's default inference dictionary-encodes all-string
      // arrays; `fromArrays`/`fromDocuments` override that to plain Utf8
      // (matches real query data; avoids surprising type shifts).
      const fromArrays = Table.fromArrays({ s: ['a', 'b', null] });
      expect(fromArrays.getChild('s').type.typeId).toBe(Type.Utf8);

      const fromDocuments = Table.fromDocuments([{ s: 'a' }, { s: 'b' }]);
      expect(fromDocuments.getChild('s').type.typeId).toBe(Type.Utf8);
    });
  });

  describe('withNullability', () => {
    const nullability = (table: Table) =>
      Object.fromEntries(
        [...table.getSchema().scalar_types].map(([name, type]) => [name, type.nullable]),
      );

    it('sets the nullability of the named fields and keeps the values', () => {
      const table = Table.fromArrays({ x: [1, 2], y: ['a', null], z: [true, false] });
      const declared = table.withNullability({ x: false, z: false });
      expect({
        before: nullability(table),
        after: nullability(declared),
        rows: declared.toRecords(),
      }).toEqual({
        before: { x: true, y: true, z: true },
        after: { x: false, y: true, z: false },
        rows: table.toRecords(),
      });
    });

    it('returns the table when every named field has its nullability', () => {
      const table = Table.fromArrays({ x: [1] });
      expect(table.withNullability({ x: true })).toBe(table);
    });

    it('refuses to declare a column with nulls not nullable', () => {
      const table = Table.fromArrays({ y: ['a', null] });
      expect(() => table.withNullability({ y: false })).toThrow(TypeError);
    });
  });

  describe('append', () => {
    it('append adds new columns', () => {
      const table = Table.fromArrays({ x: [1, 2, 3] });
      const extended = table.append(['y', columnFromArray([10, 20, 30])]);
      expect(extended.names).toEqual(['x', 'y']);
      expect([...extended]).toEqual([
        { x: 1, y: 10 },
        { x: 2, y: 20 },
        { x: 3, y: 30 },
      ]);
    });
  });

  describe('mismatched batch layout', () => {
    /** A 2-record-batch Arrow column, as a chunked ClickHouse result arrives. */
    function multiBatchColumn(first: number[], second: number[]) {
      const a = columnFromArray(first);
      const b = columnFromArray(second);
      return new ArrowColumn([...a.data, ...b.data], a.type);
    }

    it('preserves a uniformly multi-batch source row-wise', () => {
      const table = Table.fromArrow(
        tableFromColumns([['x', multiBatchColumn([1, 2, 3], [4, 5, 6])]]),
      );
      // Uniform layout is left untouched (streamed batches preserved).
      expect(table.getChild('x').toArrow().data.length).toBe(2);
      expect(table.toRecords()).toEqual([
        { x: 1 },
        { x: 2 },
        { x: 3 },
        { x: 4 },
        { x: 5 },
        { x: 6 },
      ]);
    });

    it('aligns single-batch derived columns to a multi-batch base for toRecords', () => {
      // Reproduces the production crash: deriving a single-batch column onto
      // a multi-batch ClickHouse result left columns with mismatched record
      // batches, so Flechette's row factory read `.at` off an undefined batch.
      const base = Table.fromArrow(
        tableFromColumns([['x', multiBatchColumn([1, 2, 3], [4, 5, 6])]]),
      );
      const derived = deriveTable(base, { y: { fn: (row) => (row.x as number) * 10 } });

      // Layout collapsed to a single consistent batch across both columns.
      expect(derived.getChild('x').toArrow().data.length).toBe(1);
      expect(derived.getChild('y').toArrow().data.length).toBe(1);
      expect(derived.toRecords()).toEqual([
        { x: 1, y: 10 },
        { x: 2, y: 20 },
        { x: 3, y: 30 },
        { x: 4, y: 40 },
        { x: 5, y: 50 },
        { x: 6, y: 60 },
      ]);
    });

    it('preserves bigint extraction while aligning record batches', () => {
      const first = columnFromArray([9007199254740993n], int64(), { useBigInt: true });
      const second = columnFromArray([9007199254740995n], int64(), { useBigInt: true });
      const bigint = new ArrowColumn([...first.data, ...second.data], first.type);
      const table = Table.fromArrow(tableFromColumns([['x', bigint]]));

      expect(table.toRecords()).toEqual([{ x: 9007199254740993n }, { x: 9007199254740995n }]);
      expect(
        deriveTable(table, { label: { fn: (_row, index) => `row-${index}` } }).toRecords(),
      ).toEqual([
        { x: 9007199254740993n, label: 'row-0' },
        { x: 9007199254740995n, label: 'row-1' },
      ]);
    });

    it('keeps a multi-batch result aligned when its temporal column gets normalized', () => {
      // A multi-batch result with a non-millisecond timestamp
      // (`maxOrNull(Timestamp)` over `DateTime64(9)`): `normalizeArrowDates`
      // rebuilds the temporal column batch by batch, so every column keeps
      // the same layout and rows read across both batches.
      const ts = (vals: number[]) =>
        new ArrowColumn([
          ...columnFromArray(vals.slice(0, 3), timestamp(TimeUnit.NANOSECOND)).data,
          ...columnFromArray(vals.slice(3), timestamp(TimeUnit.NANOSECOND)).data,
        ]);
      const table = Table.fromArrow(
        tableFromColumns([
          ['n', multiBatchColumn([1, 2, 3], [4, 5, 6])],
          ['LastSeen', ts([100, 200, 300, 400, 500, 600])],
        ]),
      );

      expect(
        table.names.map((name) =>
          table
            .getChild(name)
            .toArrow()
            .data.map((batch) => batch.length),
        ),
      ).toEqual([
        [3, 3],
        [3, 3],
      ]);
      const rows = table.toRecords();
      expect(rows.map((row) => row.n)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(rows.map((row) => (row.LastSeen as Date).valueOf())).toEqual([
        100, 200, 300, 400, 500, 600,
      ]);
    });
  });

  describe('source (provenance)', () => {
    const source: TableSource = {
      database: {
        query: {
          text: 'SELECT * FROM t',
          executed: 'SELECT * FROM db.t',
          parameters: { limit: 5 },
        },
        transport: { responseHeaders: { 'x-clickhouse-query-id': 'q1' }, queryId: 'q1' },
      },
    };

    function seeded(): Table {
      return Table.fromArrays({ id: [1, 2, 3], grp: ['a', 'a', 'b'] }).withSource(source);
    }

    it('defaults to undefined', () => {
      expect(Table.fromArrays({ id: [1] }).source).toBeUndefined();
    });

    it('stamps and reads back provenance', () => {
      expect(seeded().source).toEqual(source);
    });

    it('preserves the source through single-input transforms', () => {
      const base = seeded();
      expect(base.filter((row) => row.id !== 2).source).toEqual(source);
      expect(base.select(['id']).source).toEqual(source);
      expect(base.rename({ id: 'identifier' }).source).toEqual(source);
      expect(base.orderby([{ column: 'id', direction: 'desc' }]).source).toEqual(source);
      expect(base.slice(0, 1).source).toEqual(source);
      expect(base.dedupe(['grp']).source).toEqual(source);
      expect(base.derive({ doubled: { fn: (row) => (row.id as number) * 2 } }).source).toEqual(
        source,
      );
      expect(base.map({ id: { fn: (row) => (row.id as number) + 1 } }).source).toEqual(source);
      expect(base.drop(['grp']).source).toEqual(source);
      expect(base.withMeta({ display: 'x' }).source).toEqual(source);
      expect(base.withColumnMeta({ id: { label: 'ID' } }).source).toEqual(source);
    });

    it('builds a memory node from both inputs on join', () => {
      const left = Table.fromArrays({ k: [1, 2], l: ['x', 'y'] }).withSource(source);
      const rightSource: TableSource = { database: { query: { executed: 'right' } } };
      const right = Table.fromArrays({ k: [1], r: ['R'] }).withSource(rightSource);
      expect(left.joinLeft(right, [['k', 'k']]).source).toEqual({
        memory: { sources: [source, rightSource] },
      });
    });

    it('builds a memory node from both inputs on cross', () => {
      const left = Table.fromArrays({ a: [1] }).withSource(source);
      const rightSource: TableSource = { database: { query: { executed: 'right' } } };
      const right = Table.fromArrays({ b: [2] }).withSource(rightSource);
      expect(left.cross(right).source).toEqual({ memory: { sources: [source, rightSource] } });
    });

    it('omits sourceless inputs from a memory node', () => {
      const left = Table.fromArrays({ k: [1] }).withSource(source);
      const right = Table.fromArrays({ k: [1], r: ['R'] }); // no source
      expect(left.joinLeft(right, [['k', 'k']]).source).toEqual({ memory: { sources: [source] } });
    });

    it('leaves source undefined when no input has provenance', () => {
      const left = Table.fromArrays({ k: [1] });
      const right = Table.fromArrays({ k: [1], r: ['R'] });
      expect(left.joinLeft(right, [['k', 'k']]).source).toBeUndefined();
    });
  });
});

describe('Table construction', () => {
  it('keeps no column metadata for a column named like an Object.prototype property', () => {
    expect(Table.fromArrays({ constructor: [1], toString: [2] }).columnMeta).toEqual({});
  });

  it('reuses column metadata that needs no pruning, and prunes it into column order otherwise', () => {
    const arrow = Table.fromArrays({ a: [1], b: [2], c: [3] }).toArrow();
    const ordered = { a: { label: 'A' }, c: { label: 'C' } };
    const reversed = { c: { label: 'C' }, a: { label: 'A' } };
    const stale = { a: { label: 'A' }, gone: { label: 'Gone' } };
    const empty = { a: { label: 'A' }, b: EMPTY_META };
    const pruned = (columnMeta: Record<string, ColumnMeta>) => {
      const kept = Table.fromArrow(arrow, undefined, columnMeta).columnMeta;
      return { reused: kept === columnMeta, keys: Object.keys(kept) };
    };
    expect({
      ordered: pruned(ordered),
      reversed: pruned(reversed),
      stale: pruned(stale),
      empty: pruned(empty),
    }).toEqual({
      ordered: { reused: true, keys: ['a', 'c'] },
      reversed: { reused: false, keys: ['a', 'c'] },
      stale: { reused: false, keys: ['a'] },
      empty: { reused: false, keys: ['a'] },
    });
  });

  it('assigns distinct ids that stay fixed once read', () => {
    const first = Table.fromArrays({ a: [1] });
    const second = Table.fromArrow(first.toArrow());
    const id = second.id;
    expect({ distinct: first.id !== id, fixed: second.id === id }).toEqual({
      distinct: true,
      fixed: true,
    });
  });

  it('aligns record batches only when the columns split them differently', () => {
    const aligned = tableFromColumns({
      a: columnFromArray([1, 2, 3], int32()),
      b: columnFromArray([4, 5, 6], int32()),
    });
    const split = tableFromColumns({
      a: columnFromArray([1, 2, 3], int32(), { maxBatchRows: 2 }),
      b: columnFromArray([4, 5, 6], int32()),
    });
    const realigned = Table.fromArrow(split).toArrow();
    expect({
      kept: Table.fromArrow(aligned).toArrow() === aligned,
      batches: realigned.children.map((column) => column.data.map((batch) => batch.length)),
      rows: Table.fromArrow(split).toRecords(),
    }).toEqual({
      kept: true,
      batches: [[3], [3]],
      rows: [
        { a: 1, b: 4 },
        { a: 2, b: 5 },
        { a: 3, b: 6 },
      ],
    });
  });
});

/**
 * Returns IPC bytes for nullable, non-null, dictionary, and sparse union
 * columns split into record batches of at most `maxBatchRows` rows.
 */
function readerIPC(maxBatchRows: number): Uint8Array {
  const options = { maxBatchRows };
  return tableToIPC(
    tableFromColumns({
      nullable: columnFromArray([1, null, 3, null, 5], int32(), options),
      dense: columnFromArray([0.5, 1.5, 2.5, 3.5, 4.5], float64(), options),
      label: columnFromArray(['a', 'b', null, 'a', 'c'], dictionary(utf8()), options),
      either: columnFromArray(
        [1, 'x', null, 4, 'y'],
        union(UnionMode.Sparse, [int32(), utf8()], [0, 1], (value) =>
          typeof value === 'string' ? 1 : 0,
        ),
        options,
      ),
    }),
    { format: 'stream' },
  )!;
}

/** Returns own function-valued properties of Flechette tables, columns, and batches by path. */
function ownFunctions(arrow: ArrowTable): Map<string, unknown> {
  const functions = new Map<string, unknown>();
  const visit = (value: object, path: string) => {
    for (const [key, property] of Object.entries(value)) {
      if (typeof property === 'function') {
        functions.set(`${path}.${key}`, property);
      }
    }
  };
  const visitBatch = (batch: Batch<unknown>, path: string) => {
    visit(batch, path);
    batch.children?.forEach((child, index) => visitBatch(child, `${path}.children[${index}]`));
    // Flechette does not export `DictionaryBatch`, the class that holds `dictionary`.
    const { dictionary } = batch as { dictionary?: unknown };
    if (dictionary instanceof ArrowColumn) {
      visitColumn(dictionary, `${path}.dictionary`);
    }
  };
  const visitColumn = (column: ArrowColumn<unknown>, path: string) => {
    visit(column, path);
    column.data.forEach((batch, index) => visitBatch(batch, `${path}.data[${index}]`));
  };
  visit(arrow, 'table');
  arrow.names.forEach((name) => visitColumn(arrow.getChild(name), name));
  return functions;
}

/** Returns paths where an own function differs between two decodes of the same bytes. */
function perInstanceFunctionPaths(ipc: Uint8Array): string[] {
  const first = ownFunctions(Table.fromArrowIPC(ipc).toArrow());
  const second = ownFunctions(Table.fromArrowIPC(ipc).toArrow());
  return [...first].filter(([path, value]) => second.get(path) !== value).map(([path]) => path);
}

describe('Table.fromArrowIPC readers', () => {
  it('creates no own functions with different identities across decodes', () => {
    expect({
      single: perInstanceFunctionPaths(readerIPC(5)),
      batched: perInstanceFunctionPaths(readerIPC(2)),
    }).toEqual({ single: [], batched: [] });
  });

  it.each([
    ['one record batch', 5, [0, 5]],
    ['several record batches', 2, [0, 2, 4, 5]],
  ])('reads columns and rows from %s', (_, maxBatchRows, offsets) => {
    const arrow = Table.fromArrowIPC(readerIPC(maxBatchRows)).toArrow();
    const columns = Object.fromEntries(
      arrow.names.map((name) => {
        const column = arrow.getChild(name);
        return [
          name,
          {
            offsets: Array.from(column.offsets),
            at: Array.from({ length: column.length }, (_, index) => column.at(index)),
            batchAt: column.data.map((batch) =>
              Array.from({ length: batch.length }, (_, index) => batch.at(index)),
            ),
            toArray: Array.from(column.toArray()),
            iterate: [...column],
          },
        ];
      }),
    );
    const rows = [
      { nullable: 1, dense: 0.5, label: 'a', either: 1 },
      { nullable: null, dense: 1.5, label: 'b', either: 'x' },
      { nullable: 3, dense: 2.5, label: null, either: null },
      { nullable: null, dense: 3.5, label: 'a', either: 4 },
      { nullable: 5, dense: 4.5, label: 'c', either: 'y' },
    ];
    const column = (name: keyof (typeof rows)[number]) => {
      const values = rows.map((row) => row[name]);
      return {
        offsets,
        at: values,
        batchAt: offsets.slice(1).map((end, batch) => values.slice(offsets[batch], end)),
        toArray: values,
        iterate: values,
      };
    };
    expect({
      columns,
      toArray: arrow.toArray(),
      iterate: [...arrow],
      at: Array.from({ length: arrow.numRows + 1 }, (_, index) => arrow.at(index)),
    }).toEqual({
      columns: {
        nullable: column('nullable'),
        dense: column('dense'),
        label: column('label'),
        either: column('either'),
      },
      toArray: rows,
      iterate: rows,
      at: [...rows, null],
    });
  });
});

describe('transport schemas', () => {
  it('reuses the encoded schema of a separately built table with the same fields', () => {
    const build = (start: number) =>
      Table.fromArrays({ value: [start, start + 1], name: ['a', 'b'] });
    const first = build(0).toArrowPacket(true);
    // The transport computes a schema key through `KeyText`.
    const keys = vi.spyOn(KeyText.prototype, 'hashPayload');
    try {
      const second = build(10).toArrowPacket(true);
      expect({
        keys: keys.mock.calls.length,
        same: 'arrow' in first && 'arrow' in second && first.arrow.schema === second.arrow.schema,
      }).toEqual({ keys: 0, same: true });
    } finally {
      keys.mockRestore();
    }
  });
});
