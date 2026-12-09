import { dictionary, int32, largeUtf8, nullType, Type, utf8 } from '@uwdata/flechette';
import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { CodecDecodeError } from '@noemata/table/codec_errors.ts';
import { Column } from '@noemata/table/column.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { parseJSONExpression } from './json_parse_compiler.ts';

describe('parseJSONExpression (dispatch)', () => {
  test('Column(Utf8) → Column re-tagged json, lazily decoded, bytes untouched', () => {
    const source = Column.fromArray(['{"a":1}', null, '[1,2]'], utf8());

    const result = parseJSONExpression(source);
    expect(result).toBeInstanceOf(Column);
    const column = result as Column;

    // Logical (decoded) reads.
    expect(column.raw(0)).toEqual({ a: 1 });
    expect(column.raw(1)).toBeNull();
    expect(column.raw(2)).toEqual([1, 2]);
    expect(column.meta.codec).toBe('json');

    // Physical bytes are untouched — the raw Arrow column is the
    // original Utf8 strings.
    expect(column.toArrow().at(0)).toBe('{"a":1}');
  });

  test('Column(Dictionary(Utf8)) — a LowCardinality string — is accepted', () => {
    // A genuine LowCardinality(String) column, the shape ClickHouse
    // delivers (built explicitly here — `fromDocuments` now yields Utf8).
    const column = Column.fromArray(['{"a":1}', null], dictionary(utf8()));
    expect(column.type.typeId).toBe(Type.Dictionary);

    const result = parseJSONExpression(column) as Column;
    expect(result.raw(0)).toEqual({ a: 1 });
    expect(result.raw(1)).toBeNull();
    expect(result.meta.codec).toBe('json');
  });

  test('Column(LargeUtf8) — another Arrow string — is accepted', () => {
    // `Utf8View` is also accepted (see the codec test) but Flechette
    // can only read it from IPC, not build one from values.
    const column = Column.fromArray(['{"a":1}', null], largeUtf8());
    expect(column.type.typeId).toBe(Type.LargeUtf8);

    const result = parseJSONExpression(column) as Column;
    expect(result.raw(0)).toEqual({ a: 1 });
    expect(result.raw(1)).toBeNull();
    expect(result.meta.codec).toBe('json');
  });

  test('raw JSON string → decoded value (the context / handlebars path)', () => {
    expect(parseJSONExpression('{"name":"Ada"}')).toEqual({ name: 'Ada' });
    expect(parseJSONExpression('[1,2,3]')).toEqual([1, 2, 3]);
  });

  test('raw non-string primitive throws', () => {
    expect(() => parseJSONExpression(42)).toThrow(/expected a Column, Scalar, or JSON string/);
  });

  test('Scalar(Utf8) → Scalar eager-decoded, physical type + codec kept', () => {
    const result = parseJSONExpression(new Scalar(utf8(), '{"b":2}'));
    expect(result).toBeInstanceOf(Scalar);
    const scalar = result as Scalar;
    expect(scalar.value).toEqual({ b: 2 });
    expect(scalar.type).toEqual(utf8());
    expect(scalar.meta.codec).toBe('json');
  });

  test('null source, null-typed Scalar, and null string-cell → null / tagged null', () => {
    expect(parseJSONExpression(null)).toBeNull();
    expect(parseJSONExpression(undefined)).toBeNull();

    // A null-typed scalar (the null value itself) passes through tagged.
    const nullScalar = parseJSONExpression(new Scalar(nullType(), null)) as Scalar;
    expect(nullScalar.value).toBeNull();
    expect(nullScalar.meta.codec).toBe('json');

    // A null cell of a string column keeps its type and tag.
    const scalar = parseJSONExpression(new Scalar(utf8(), null)) as Scalar;
    expect(scalar.value).toBeNull();
    expect(scalar.meta.codec).toBe('json');
  });

  test('non-Utf8 Column fails fast on the codec physical-type guard', () => {
    const source = Column.fromArray([1, 2], int32());
    expect(() => parseJSONExpression(source)).toThrow(/does not accept Arrow type/);
  });

  test('non-string Scalar throws — even when its value is null', () => {
    expect(() => parseJSONExpression(new Scalar(int32(), 5))).toThrow(/does not accept Arrow type/);
    // The type guard runs before the null short-circuit, so a null value
    // of a concrete non-string type is rejected, not silently mis-tagged.
    expect(() => parseJSONExpression(new Scalar(int32(), null))).toThrow(
      /does not accept Arrow type/,
    );
  });

  test('a whole Table is rejected — it names no column', () => {
    const table = Table.fromDocuments([{ x: 1 }]);
    expect(() => parseJSONExpression(table)).toThrow(/names no column/);
  });

  test('malformed JSON surfaces as CodecDecodeError (scalar path is eager)', () => {
    expect(() => parseJSONExpression(new Scalar(utf8(), 'not json'))).toThrow(CodecDecodeError);
  });
});

describe('@expr/json_parse (engine)', () => {
  test('parses a string column in @expr/map position, decoding lazily', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/map',
      '@expr/json_parse',
      '@expr/_fn',
    ]);

    // `fromDocuments` now builds the string column as plain Utf8.
    const source = Table.fromDocuments([
      { id: 1, payload: '{"a":1}' },
      { id: 2, payload: '{"a":2}' },
    ]);
    expect(source.getChild('payload').type.typeId).toBe(Type.Utf8);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': source },
            as: {
              payload: { '@expr/json_parse': {} },
            },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);

    // Decoded logical values, schema position preserved.
    expect(result.names).toEqual(['id', 'payload']);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { id: 1, payload: { a: 1 } },
      { id: 2, payload: { a: 2 } },
    ]);

    // Lazy: physical bytes stay the raw JSON strings; the column is
    // codec-tagged rather than eagerly materialized.
    const payload = result.getChild('payload');
    expect(payload.meta.codec).toBe('json');
    expect(payload.toArrow().at(0)).toBe('{"a":1}');

    hooks.dispose();
  });
});
