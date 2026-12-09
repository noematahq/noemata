import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import type { Context } from '../../../runtime/context/context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';

function serialize(table: Table): Record<string, unknown>[] {
  return [...table].map((row) => ({ ...row }));
}

describe('@expr/derive', () => {
  test('adds arquero-derived columns (object form)', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/derive', '@expr/cel']);

    const source = Table.fromDocuments([
      { x: 1, y: 10 },
      { x: 2, y: 20 },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/derive': {
            from: { '@expr/literal': source },
            as: {
              doubled: 'x * 2',
              sum: 'x + y',
            },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([
      { x: 1, y: 10, doubled: 2, sum: 11 },
      { x: 2, y: 20, doubled: 4, sum: 22 },
    ]);

    hooks.dispose();
  });

  test('adds arquero-derived columns (tuple form)', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/derive', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/derive': [{ '@expr/literal': source }, { as: { doubled: 'x * 2' } }],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([
      { x: 1, doubled: 2 },
      { x: 2, doubled: 4 },
    ]);

    hooks.dispose();
  });

  test('preserves declaration order of derived columns', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/derive', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/derive': {
            from: { '@expr/literal': source },
            as: {
              c: 'x + 2',
              a: 'x',
              b: 'x + 1',
            },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['x', 'c', 'a', 'b']);

    hooks.dispose();
  });

  test('preserves source columns when no derived columns are added', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/derive', '@expr/cel']);

    const source = Table.fromDocuments([
      { x: 1, y: 'a' },
      { x: 2, y: 'b' },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/derive': {
            from: { '@expr/literal': source },
            as: {},
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([
      { x: 1, y: 'a' },
      { x: 2, y: 'b' },
    ]);

    hooks.dispose();
  });

  test('preserves source column types through derive', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/derive', '@expr/cel']);

    const source = Table.fromDocuments([{ ts: new Date('2024-01-01T00:00:00Z'), v: 1 }]);
    const sourceType = source.fields().find((f) => f.name === 'ts')!.type;

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/derive': {
            from: { '@expr/literal': source },
            as: { doubled: 'v * 2' },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    const resultType = result.fields().find((f) => f.name === 'ts')!.type;
    expect(resultType).toEqual(sourceType);

    hooks.dispose();
  });

  test('resolves context-bound identifiers in CEL string entries', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/derive', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);

    (hooks.context as Context).set('factor', new BehaviorSubject<unknown>(10n));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/derive': {
            from: { '@expr/literal': source },
            as: { scaled: 'x * factor' },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([
      { x: 1, scaled: 10 },
      { x: 2, scaled: 20 },
    ]);

    hooks.dispose();
  });
});

describe('@expr/derive in place', () => {
  test('a source that grows from one row to two derives each column from the new source', async () => {
    const { env } = await createInstanceEnv(['@expr/literal', '@expr/derive', '@expr/cel']);
    const slot = new ExpressionSlot<Table>(env);
    const derive = (documents: Record<string, unknown>[]) => ({
      '@expr/derive': {
        from: { '@expr/literal': Table.fromDocuments(documents) },
        as: { y: 'x * 2' },
      },
    });
    const outcomes: unknown[] = [];
    slot.set(derive([{ x: 1 }]));
    const subscription = slot.output$.subscribe({
      next: (table) => outcomes.push(serialize(table)),
      error: (error: unknown) => outcomes.push({ error: String(error) }),
    });

    slot.set(derive([{ x: 1 }, { x: 2 }]));

    expect(outcomes).toEqual([
      [{ x: 1, y: 2 }],
      [
        { x: 1, y: 2 },
        { x: 2, y: 4 },
      ],
    ]);
    subscription.unsubscribe();
    slot.dispose();
  });
});
