import { field, int32, largeList, list, struct, Type, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { unnestTable } from '@noemata/table/ops/unnest.ts';

describe('unnestTable', () => {
  test('explodes a native List(Struct) into a Struct column (CEL json() output)', () => {
    // `@expr/cel` `json(body.items)` over an array-of-objects yields a native
    // List(Struct); unnest must produce one Struct row per element.
    const t = Table.fromArrays(
      { id: [1, 2], items: [[{ a: 1 }, { a: 2 }], [{ a: 3 }]] },
      { types: { id: int32(), items: list(field('e', struct([field('a', int32())]))) } },
    );
    const out = unnestTable(t, 'items');
    expect(out.getChild('items').type.typeId).toBe(Type.Struct);
    expect([...out]).toEqual([
      { id: 1, items: { a: 1 } },
      { id: 1, items: { a: 2 } },
      { id: 2, items: { a: 3 } },
    ]);
  });

  test('preserves the declared element type (Int32 stays Int32, String stays Utf8)', () => {
    const t = Table.fromArrays(
      { nums: [[10, 20]], tags: [['a', 'b']] },
      { types: { nums: list(field('n', int32())), tags: largeList(field('t', utf8())) } },
    );
    expect(unnestTable(t, 'nums').getChild('nums').type.typeId).toBe(Type.Int);
    expect(unnestTable(t, 'tags').getChild('tags').type.typeId).toBe(Type.Utf8);
  });

  test('explodes a native Arrow list column (ClickHouse Array(T)), copying other columns', () => {
    // CH `Array(Int32)` arrives as a native List (typed-array cells), and
    // `Array(String)` as a List of plain arrays — both must explode.
    const t = Table.fromArrays(
      { id: [1, 2, 3], nums: [[10, 20], [], [30]], strs: [['a'], ['b', 'c'], []] },
      {
        types: {
          id: int32(),
          nums: list(field('n', int32())),
          strs: largeList(field('s', utf8())),
        },
      },
    );
    expect([...unnestTable(t, 'nums')]).toEqual([
      { id: 1, nums: 10, strs: ['a'] },
      { id: 1, nums: 20, strs: ['a'] },
      { id: 3, nums: 30, strs: [] },
    ]);
  });

  test('drops rows whose native list cell is empty or null (inner)', () => {
    const t = Table.fromArrays(
      { id: [1, 2, 3], tags: [['a', 'b'], [], null] },
      { types: { id: int32(), tags: list(field('t', utf8())) } },
    );
    expect([...unnestTable(t, 'tags')]).toEqual([
      { id: 1, tags: 'a' },
      { id: 1, tags: 'b' },
    ]);
  });

  test('explodes a json array column into one row per element, copying other columns', () => {
    const t = Table.fromArrays(
      { id: [1, 2], tags: [['a', 'b', 'c'], ['d']] },
      {
        columnMeta: {
          tags: { codec: 'json' },
        },
      },
    );
    expect([...unnestTable(t, 'tags')]).toEqual([
      { id: 1, tags: 'a' },
      { id: 1, tags: 'b' },
      { id: 1, tags: 'c' },
      { id: 2, tags: 'd' },
    ]);
  });

  test('drops rows whose array is empty or null (inner)', () => {
    const t = Table.fromArrays(
      { id: [1, 2, 3, 4], tags: [['a'], [], null, ['b', 'c']] },
      { columnMeta: { tags: { codec: 'json' } } },
    );
    expect([...unnestTable(t, 'tags')]).toEqual([
      { id: 1, tags: 'a' },
      { id: 4, tags: 'b' },
      { id: 4, tags: 'c' },
    ]);
  });

  test('treats a non-array cell as a singleton', () => {
    const t = Table.fromArrays(
      { id: [1, 2], val: ['scalar', ['x', 'y']] },
      {
        columnMeta: {
          val: { codec: 'json' },
        },
      },
    );
    expect([...unnestTable(t, 'val')]).toEqual([
      { id: 1, val: 'scalar' },
      { id: 2, val: 'x' },
      { id: 2, val: 'y' },
    ]);
  });

  test('round-trips array-of-object elements through the json codec', () => {
    const t = Table.fromArrays(
      {
        id: [1],
        blocks: [
          [
            { type: 'text', text: 'hi' },
            { type: 'tool_use', name: 'bash' },
          ],
        ],
      },
      { columnMeta: { blocks: { codec: 'json' } } },
    );
    expect([...unnestTable(t, 'blocks')]).toEqual([
      { id: 1, blocks: { type: 'text', text: 'hi' } },
      { id: 1, blocks: { type: 'tool_use', name: 'bash' } },
    ]);
  });

  test('produces an empty table when every row drops out', () => {
    const t = Table.fromArrays(
      { id: [1, 2], tags: [[], null] },
      {
        columnMeta: {
          tags: { codec: 'json' },
        },
      },
    );
    const result = unnestTable(t, 'tags');
    expect(result.numRows).toBe(0);
    expect(result.names).toEqual(['id', 'tags']);
  });

  test('throws on an unknown column', () => {
    const t = Table.fromArrays({ id: [1] });
    expect(() => unnestTable(t, 'missing')).toThrow(/no column named "missing"/);
  });

  test('preserves the source table provenance', () => {
    const source = { database: { query: { executed: 'q' } } };
    const t = Table.fromArrays(
      { id: [1], tags: [['a', 'b']] },
      {
        columnMeta: {
          tags: { codec: 'json' },
        },
      },
    ).withSource(source);
    expect(unnestTable(t, 'tags').source).toEqual(source);
  });
});
