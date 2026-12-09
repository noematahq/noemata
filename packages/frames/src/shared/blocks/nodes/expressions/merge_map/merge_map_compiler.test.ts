import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { readEntries } from '@noemata/table/map_column.ts';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

const EXPRESSIONS = ['@expr/literal', '@expr/merge_map', '@expr/cel'];

function mapRows(table: Table, column: string): Array<Array<readonly [string, string]>> {
  return [...table.getChild(column).toArray()].map((value) => [...readEntries(value)]);
}

describe('@expr/merge_map', () => {
  test('builds a map column from entries when none exists', async () => {
    const { hooks } = await createCompilerEnv(EXPRESSIONS);
    const source = Table.fromDocuments([
      { service: 'checkout', region: 'eu' },
      { service: 'cart', region: 'us' },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/merge_map': {
            from: { '@expr/literal': source },
            into: 'attributes',
            entries: { 'service.name': 'service', region: 'region' },
          },
        },
        compilationContext,
      );
    });

    expect(mapRows(await firstValueFrom(result$), 'attributes')).toEqual([
      [
        ['service.name', 'checkout'],
        ['region', 'eu'],
      ],
      [
        ['service.name', 'cart'],
        ['region', 'us'],
      ],
    ]);
  });

  test('layers entries over an existing map, and a null entry removes its key', async () => {
    const { hooks } = await createCompilerEnv(EXPRESSIONS);
    const source = Table.fromDocuments([
      { tier: 'silver', drop: null },
      { tier: 'bronze', drop: null },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/merge_map': {
            from: {
              '@expr/merge_map': {
                from: { '@expr/literal': source },
                into: 'attributes',
                entries: { tier: "'gold'", keep: "'kept'" },
              },
            },
            into: 'attributes',
            entries: { tier: 'tier', keep: 'drop' },
          },
        },
        compilationContext,
      );
    });

    // `tier` takes the later value; `keep` is removed because its entry is null.
    expect(mapRows(await firstValueFrom(result$), 'attributes')).toEqual([
      [['tier', 'silver']],
      [['tier', 'bronze']],
    ]);
  });
});
