import { describe, expect, it } from 'vitest';
import {
  columnFromArray,
  dictionary,
  field,
  fixedSizeList,
  int32,
  largeList,
  largeUtf8,
  list,
  struct,
  tableFromIPC,
  tableToIPC,
  Type,
  utf8,
  utf8View,
} from '@uwdata/flechette';
import { CodecDecodeError, CodecEncodeError } from '@noemata/table/codec_errors.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import {
  codecAcceptsType,
  encodeColumnValues,
  resolveValueCodec,
} from '@noemata/table/value_codec.ts';

describe('resolveValueCodec', () => {
  it('resolves the json codec', () => {
    const codec = resolveValueCodec('json');
    expect(codec.name).toBe('json');
    expect(codec.canonicalPhysicalType.typeId).toBe(Type.Utf8);
    expect(codec.decode('{"a":1}', utf8())).toEqual({ a: 1 });
    expect(codec.decode('', utf8())).toBeNull();
    expect(codec.encode?.({ a: 1 })).toBe('{"a":1}');
  });

  it('throws on an unknown codec', () => {
    expect(() => resolveValueCodec('nope')).toThrow(/Unknown value codec "nope"/);
  });
});

describe('codecAcceptsType', () => {
  it('accepts any Arrow string (plain or dictionary-encoded), rejects others', () => {
    const json = resolveValueCodec('json');
    expect(codecAcceptsType(json, utf8())).toBe(true);
    expect(codecAcceptsType(json, largeUtf8())).toBe(true);
    expect(codecAcceptsType(json, utf8View())).toBe(true);
    expect(codecAcceptsType(json, dictionary(utf8()))).toBe(true);
    expect(codecAcceptsType(json, dictionary(largeUtf8()))).toBe(true);
    expect(codecAcceptsType(json, int32())).toBe(false);
    // A dictionary of a non-string value type is still rejected.
    expect(codecAcceptsType(json, dictionary(int32()))).toBe(false);
  });
});

describe('encodeColumnValues', () => {
  it('encodes values and preserves nulls', () => {
    const codec = resolveValueCodec('json');
    expect(encodeColumnValues(codec, [{ a: 1 }, null, [1, 2]])).toEqual(['{"a":1}', null, '[1,2]']);
  });

  it('throws a located CodecEncodeError on failure', () => {
    const codec = resolveValueCodec('json');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    let caught: unknown;
    try {
      encodeColumnValues(codec, [{ a: 1 }, circular]);
    } catch (error) {
      caught = error;
    }
    expect(CodecEncodeError.is(caught)).toBe(true);
    expect((caught as CodecEncodeError).index).toBe(1);
  });
});

describe('Column with json codec', () => {
  const jsonColumn = (texts: (string | null)[]) =>
    new Column(columnFromArray(texts, utf8()), { codec: 'json' });

  it('decodes cells on read via at / raw / toArray / iterate, nulls pass through', () => {
    const col = jsonColumn(['{"a":1}', '[1,2]', null]);
    expect(col.raw(0)).toEqual({ a: 1 });
    expect(col.at(1).value).toEqual([1, 2]);
    expect(col.at(1).meta.codec).toBe('json');
    expect(col.raw(2)).toBeNull();
    expect(col.toArray()).toEqual([{ a: 1 }, [1, 2], null]);
    expect([...col]).toEqual([{ a: 1 }, [1, 2], null]);
  });

  it('caches decoded values with stable identity', () => {
    const col = jsonColumn(['{"a":1}']);
    expect(col.raw(0)).toBe(col.raw(0));
    expect(col.toArray()[0]).toBe(col.raw(0));
  });

  it('toArray returns a fresh copy each call, protecting the decode cache', () => {
    const col = jsonColumn(['{"a":1}', '{"b":2}']);
    // A distinct array per call → a caller can never reach the internal
    // cache to corrupt it; element identity is still the cached value.
    expect(col.toArray()).not.toBe(col.toArray());
    expect(col.toArray()[0]).toBe(col.raw(0));
  });

  it('rejects a codec whose physical type does not match the column', () => {
    expect(() => new Column(columnFromArray([1, 2], int32()), { codec: 'json' })).toThrow(
      /codec "json" does not accept Arrow type/,
    );
  });

  it('accepts a Dictionary(Utf8) (LowCardinality) column, decoding values', () => {
    const col = new Column(columnFromArray(['{"a":1}', null], dictionary(utf8())), {
      codec: 'json',
    });
    expect(col.type.typeId).toBe(Type.Dictionary);
    expect(col.raw(0)).toEqual({ a: 1 });
    expect(col.raw(1)).toBeNull();
  });

  it('leaves the underlying Arrow column physical (raw text) after decoding', () => {
    const col = jsonColumn(['{"a":1}']);
    expect(col.raw(0)).toEqual({ a: 1 }); // force decode
    expect(col.toArrow().at(0)).toBe('{"a":1}');
    expect(col.type.typeId).toBe(Type.Utf8);
  });

  it('throws a located CodecDecodeError on malformed JSON, lazily', () => {
    const col = jsonColumn(['{"a":1}', 'not json']);
    expect(col.raw(0)).toEqual({ a: 1 }); // valid cell still decodes
    let caught: unknown;
    try {
      col.raw(1);
    } catch (error) {
      caught = error;
    }
    expect(CodecDecodeError.is(caught)).toBe(true);
    expect((caught as CodecDecodeError).index).toBe(1);
  });

  it('fromArray encodes logical values into a physical Utf8 column', () => {
    const col = Column.fromArray([{ a: 1 }, null], undefined, { codec: 'json' });
    expect(col.type.typeId).toBe(Type.Utf8);
    expect(col.toArrow().at(0)).toBe('{"a":1}');
    expect(col.raw(0)).toEqual({ a: 1 });
    expect(col.raw(1)).toBeNull();
  });
});

describe('Table with json codec', () => {
  const fromObjects = () =>
    Table.fromArrays(
      { id: [1, 2], payload: [{ k: 1 }, { k: 2 }] },
      {
        columnMeta: {
          payload: { codec: 'json' },
        },
      },
    );

  it('decodes codec columns across toRecords / toColumns / iterator / rows', () => {
    const t = fromObjects();
    expect(t.toRecords()).toEqual([
      { id: 1, payload: { k: 1 } },
      { id: 2, payload: { k: 2 } },
    ]);
    expect(t.toColumns().payload).toEqual([{ k: 1 }, { k: 2 }]);
    expect([...t]).toEqual([
      { id: 1, payload: { k: 1 } },
      { id: 2, payload: { k: 2 } },
    ]);
    expect(t.row(0).get('payload').value).toEqual({ k: 1 });
    expect(t.row(1).toObject()).toEqual({ id: 2, payload: { k: 2 } });
  });

  it('stores the physical (encoded) form in Arrow', () => {
    const arrowCol = fromObjects().toArrow().getChild('payload')!;
    expect(arrowCol.type.typeId).toBe(Type.Utf8);
    expect(arrowCol.at(0)).toBe('{"k":1}');
  });

  it('tags an existing Utf8 text column for decode-on-read', () => {
    const t = Table.fromArrays(
      { payload: ['{"k":1}', '{"k":2}'] },
      { types: { payload: utf8() } },
    ).withColumnMeta({ payload: { codec: 'json' } });
    expect(t.toColumns().payload).toEqual([{ k: 1 }, { k: 2 }]);
    expect(t.toArrow().getChild('payload')!.at(0)).toBe('{"k":1}');
  });

  it('round-trips raw text through IPC even after decoding (decode never leaks into encode)', () => {
    const t = fromObjects();
    expect(t.toColumns().payload).toEqual([{ k: 1 }, { k: 2 }]); // populate the decode cache
    const ipc = tableToIPC(t.toArrow(), { format: 'stream' });
    expect(ipc).not.toBeNull();
    const back = tableFromIPC(ipc!);
    expect(back.getChild('payload')!.type.typeId).toBe(Type.Utf8);
    expect(back.getChild('payload')!.at(0)).toBe('{"k":1}');
  });

  it('propagates the codec tag through select and a row-transforming op', () => {
    const t = fromObjects();
    expect(t.select(['payload']).toColumns().payload).toEqual([{ k: 1 }, { k: 2 }]);
    expect(t.filter((row) => (row.id as number) > 1).toColumns().payload).toEqual([{ k: 2 }]);
  });

  it('encodes codec columns produced by derive', () => {
    const t = Table.fromArrays({ id: [1, 2] }).derive({
      doc: { fn: (row) => ({ id: row.id }), meta: { codec: 'json' } },
    });
    expect(t.toArrow().getChild('doc')!.type.typeId).toBe(Type.Utf8);
    expect(t.toArrow().getChild('doc')!.at(0)).toBe('{"id":1}');
    expect(t.toColumns().doc).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('re-encodes a codec column mapped through a function (stays decodable)', () => {
    const t = fromObjects().map({
      payload: { fn: (row) => ({ k: (row.payload as { k: number }).k + 10 }) },
    });
    expect(t.columnMeta.payload).toEqual({ codec: 'json' });
    expect(t.toArrow().getChild('payload')!.at(0)).toBe('{"k":11}');
    expect(t.toColumns().payload).toEqual([{ k: 11 }, { k: 12 }]);
  });

  it('drops the codec when a codec column is replaced by a plain column via map', () => {
    const t = fromObjects().map({ payload: { column: Column.fromArray(['x', 'y']) } });
    expect(t.columnMeta.payload).toBeUndefined();
    expect(t.toColumns().payload).toEqual(['x', 'y']);
  });

  it('decodes input and re-encodes value-preserving aggregates on a codec column', async () => {
    const { groupbyTable } = await import('./ops/groupby.ts');
    const { rollupTable } = await import('./ops/rollup.ts');
    const { last } = await import('./ops/aggregators.ts');
    const t = Table.fromArrays(
      { g: ['a', 'a'], payload: [{ k: 1 }, { k: 2 }] },
      {
        columnMeta: {
          payload: { codec: 'json' },
        },
      },
    );
    const out = rollupTable(groupbyTable(t, ['g']), {
      latest: { column: 'payload', aggregator: last(utf8()) },
    });
    expect(out.toArrow().getChild('latest')!.at(0)).toBe('{"k":2}');
    expect(out.toColumns().latest).toEqual([{ k: 2 }]);
  });
});

describe('table codec (opaque)', () => {
  const tableCodec = () => resolveValueCodec('table');

  it('refines acceptance by element type: any list of structs, no other lists', () => {
    const codec = tableCodec();
    const structElem = struct([field('v', int32())]);
    expect(codecAcceptsType(codec, list(structElem))).toBe(true);
    expect(codecAcceptsType(codec, largeList(structElem))).toBe(true);
    expect(codecAcceptsType(codec, fixedSizeList(structElem, 2))).toBe(true);
    expect(codecAcceptsType(codec, list(int32()))).toBe(false);
    expect(codecAcceptsType(codec, utf8())).toBe(false);
  });

  it('a mis-tagged list column is rejected at construction, not per cell', () => {
    const arrow = columnFromArray([[1, 2]], list(int32()));
    expect(() => new Column(arrow, { codec: { table: { meta: {}, columnMeta: {} } } })).toThrow(
      /does not accept Arrow type/,
    );
  });

  it('has no encoded form: fromArray and encodeColumnValues refuse clearly', () => {
    expect(() =>
      Column.fromArray([Table.fromArrays({ v: [1] })], undefined, {
        codec: { table: { meta: {}, columnMeta: {} } },
      }),
    ).toThrow('built structurally');
    expect(() => encodeColumnValues(tableCodec(), [Table.fromArrays({ v: [1] })])).toThrow(
      'no encoded form',
    );
  });
});
