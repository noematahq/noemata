import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

function waveSeries(): Table {
  const rows: Record<string, unknown>[] = [];
  for (let t = 0; t < 160; t += 1) {
    rows.push({ [TIME_BUCKET]: t * 60_000, requests: t % 20 < 10 ? 2 : 12 });
  }
  return Table.fromDocuments(rows);
}

describe('@expr/baseline compiler', () => {
  test('models the series in the standalone object form', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/baseline',
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/baseline': {
            from: { '@expr/literal': waveSeries() },
            value: 'requests',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.numRows).toBe(160);
    const row = [...result][15];
    expect(row.model).toBe('cycle');
    expect(row.expected).toBeCloseTo(12, 6);
    hooks.dispose();
  });

  test('runs as a pipeline operator and forwards the authored options', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/pipeline',
      '@expr/baseline',
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': waveSeries() },
            {
              '@expr/baseline': {
                value: 'requests',
                model: { level: {} },
                band: 0,
                as: { expected: 'typical' },
              },
            },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toContain('typical');
    expect(result.names).not.toContain('expected');
    const row = [...result][0];
    expect(row.model).toBe('level');
    expect(row.band_low).toBe(row.typical);
    hooks.dispose();
  });
});
