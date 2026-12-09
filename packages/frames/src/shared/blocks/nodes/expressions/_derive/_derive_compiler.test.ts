import { bool, float64, Type, utf8 } from '@uwdata/flechette';
import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

const READINGS = Table.fromArrays(
  { service: ['a', 'b', 'c'], value: [12, 3, null] },
  { types: { service: utf8(), value: float64() } },
);

async function derived(
  input: Record<string, unknown>,
  types: string[] = ['@expr/literal', '@expr/_derive', '@expr/pipeline'],
): Promise<Table> {
  const { hooks } = await createCompilerEnv(types);
  let result$!: Observable<Table>;
  hooks.cycle(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    result$ = compile<Table>(input as never, compilationContext);
  });
  const table = await firstValueFrom(result$);
  hooks.dispose();
  return table;
}

describe('@expr/_derive', () => {
  test('appends the declared columns as their Arrow types, calling row once per input row', async () => {
    const row = vi.fn((input: Record<string, unknown>) => ({
      level: typeof input.value === 'number' && input.value > 10 ? 'critical' : null,
      breached: typeof input.value === 'number' && input.value > 10,
      doubled: typeof input.value === 'number' ? input.value * 2 : null,
    }));
    const table = await derived({
      '@expr/_derive': {
        from: { '@expr/literal': READINGS },
        columns: { level: utf8(), breached: bool(), doubled: float64() },
        row,
      },
    });
    expect(row).toHaveBeenCalledTimes(3);
    expect(table.names).toEqual(['service', 'value', 'level', 'breached', 'doubled']);
    expect(table.fields().map((field) => field.type.typeId)).toEqual([
      Type.Utf8,
      Type.Float,
      Type.Utf8,
      Type.Bool,
      Type.Float,
    ]);
    expect(table.toRecords()).toEqual([
      { service: 'a', value: 12, level: 'critical', breached: true, doubled: 24 },
      { service: 'b', value: 3, level: null, breached: false, doubled: 6 },
      { service: 'c', value: null, level: null, breached: false, doubled: null },
    ]);
  });

  test('a key the callback leaves out is a null cell', async () => {
    const table = await derived({
      '@expr/_derive': [
        { '@expr/literal': READINGS },
        {
          columns: { note: utf8() },
          row: (input: Record<string, unknown>) => (input.service === 'a' ? { note: 'first' } : {}),
        },
      ],
    });
    expect(table.getChild('note').toArray()).toEqual(['first', null, null]);
  });

  test('runs as a pipeline step over the upstream table', async () => {
    const table = await derived({
      '@expr/pipeline': [
        { '@expr/literal': READINGS },
        {
          '@expr/_derive': {
            columns: { index: float64() },
            row: (_row: unknown, at: number) => ({ index: at }),
          },
        },
      ],
    });
    expect(Array.from(table.getChild('index').toArray())).toEqual([0, 1, 2]);
  });
});
