import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

const ENV = ['@expr/literal', '@expr/nest'] as const;

function source(): Table {
  return Table.fromArrays({ sid: ['a', 'b', 'a'], v: [1, 2, 3] });
}

/** Serialize a nested table's records, materializing sub-table cells. */
function serializeNested(table: Table, into: string): Record<string, unknown>[] {
  return table.toRecords().map((row) => ({
    ...row,
    [into]: (row[into] as Table).toRecords(),
  }));
}

describe('@expr/nest', () => {
  test('nests by key into the named sub-table column (object form)', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/nest': { from: { '@expr/literal': source() }, by: 'sid', into: 'series' },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['sid', 'series']);
    expect(serializeNested(result, 'series')).toEqual([
      { sid: 'a', series: [{ v: 1 }, { v: 3 }] },
      { sid: 'b', series: [{ v: 2 }] },
    ]);
    expect(result.columnMeta.series).toEqual({
      codec: { table: { meta: {}, columnMeta: {} } },
    });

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
          '@expr/nest': [{ '@expr/literal': source() }, { by: ['sid'], into: 'data' }],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['sid', 'data']);
    expect(serializeNested(result, 'data')).toEqual([
      { sid: 'a', data: [{ v: 1 }, { v: 3 }] },
      { sid: 'b', data: [{ v: 2 }] },
    ]);

    hooks.dispose();
  });
});
