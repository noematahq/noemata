import { dictionary, Type, utf8 } from '@uwdata/flechette';
import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

const ENV = ['@expr/literal', '@expr/map', '@expr/json_parse', '@expr/_fn'] as const;

function source(): Table {
  return Table.fromDocuments([
    { id: 1, payload: '{"a":1}' },
    { id: 2, payload: '{"a":2}' },
  ]);
}

describe('@expr/map', () => {
  test('replaces a column in place (object form), preserving siblings and position', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': source() },
            as: { payload: { '@expr/json_parse': {} } },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['id', 'payload']);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { id: 1, payload: { a: 1 } },
      { id: 2, payload: { a: 2 } },
    ]);

    hooks.dispose();
  });

  test('parses a dictionary-encoded (LowCardinality) string column', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    // A genuine LowCardinality(String) column — the json codec accepts
    // dictionary-encoded UTF-8, not just plain Utf8.
    const dict = Table.fromArrays(
      { payload: ['{"a":1}', '{"a":2}'] },
      { types: { payload: dictionary(utf8()) } },
    );
    expect(dict.getChild('payload').type.typeId).toBe(Type.Dictionary);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': dict },
            as: { payload: { '@expr/json_parse': {} } },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.getChild('payload').raw(0)).toEqual({ a: 1 });
    expect(result.getChild('payload').raw(1)).toEqual({ a: 2 });

    hooks.dispose();
  });

  test('tuple form is equivalent', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': [
            { '@expr/literal': source() },
            { as: { payload: { '@expr/json_parse': {} } } },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.getChild('payload').raw(0)).toEqual({ a: 1 });

    hooks.dispose();
  });

  test('feeds the named column (not the table) to the entry operator', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let received: unknown;
    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': source() },
            as: {
              id: {
                '@expr/_fn': {
                  callback: (value: unknown) => {
                    received = value;
                    return Column.fromArray(
                      Array.from((value as Column).toArray()).map((v) => Number(v) * 10),
                    );
                  },
                },
              },
            },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(received).toBeInstanceOf(Column);
    expect(Array.from(result.getChild('id').toArray())).toEqual([10, 20]);

    hooks.dispose();
  });

  test('empty columns record passes the source through unchanged', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': { from: { '@expr/literal': source() }, as: {} },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { id: 1, payload: '{"a":1}' },
      { id: 2, payload: '{"a":2}' },
    ]);

    hooks.dispose();
  });

  test('mapping a non-existent column errors', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': source() },
            as: { nope: { '@expr/json_parse': {} } },
          },
        },
        compilationContext,
      );
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/no column named "nope"/);

    hooks.dispose();
  });

  test('an entry that does not return a Column errors', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': source() },
            as: { id: { '@expr/_fn': { callback: () => 42 } } },
          },
        },
        compilationContext,
      );
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/must return a Column/);

    hooks.dispose();
  });
});

test('pipeline map transforms columns named as, from, and columns', async () => {
  const { hooks, context } = await createCompilerEnv([...ENV, '@expr/pipeline']);
  const table = Table.fromDocuments([{ as: '1', from: '2', columns: '3', untouched: 4 }]);
  try {
    const result$ = hooks.cycle(() =>
      useCompiler()<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': table },
            {
              '@expr/map': {
                as: {
                  as: { '@expr/json_parse': {} },
                  from: { '@expr/json_parse': {} },
                  columns: { '@expr/json_parse': {} },
                },
              },
            },
          ],
        },
        context,
      ),
    );
    const result = await firstValueFrom(result$);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { as: 1, from: 2, columns: 3, untouched: 4 },
    ]);
  } finally {
    hooks.dispose();
    context.dispose();
  }
});
