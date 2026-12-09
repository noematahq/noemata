import { BehaviorSubject, firstValueFrom, of, Subject, type Observable } from 'rxjs';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { Column } from '@noemata/table/column.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { countedSource } from '../../testing/counted_source.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';

describe('@expr/cel', () => {
  test('Table source → Column with per-row evaluation', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Column>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Column>(
        {
          '@expr/cel': { from: { '@expr/literal': source }, expression: 'x + 10' },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result).toBeInstanceOf(Column);
    expect([...result.toArrow()]).toEqual([11, 12, 13]);

    hooks.dispose();
  });

  test('Table source: comparison yields a Bool column', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Column>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Column>(
        {
          '@expr/cel': { from: { '@expr/literal': source }, expression: 'x > 1' },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result.toArrow()]).toEqual([false, true, true]);

    hooks.dispose();
  });

  test('Row source → Scalar', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const table = Table.fromDocuments([
      { x: 1, y: 10 },
      { x: 2, y: 20 },
    ]);
    const row = table.row(1);

    let result$!: Observable<Scalar>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Scalar>(
        {
          '@expr/cel': { from: { '@expr/literal': row }, expression: 'x + y' },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result).toBeInstanceOf(Scalar);
    expect(result.value).toBe(22);

    hooks.dispose();
  });

  test('context variable participates in the expression', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);

    let result$!: Observable<Column>;
    hooks.cycle(() => {
      const compile = useCompiler();
      result$ = compile<Column>(
        { '@expr/cel': { from: { '@expr/literal': source }, expression: 'x + k' } },
        new Map([['k', of(100)]]),
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result.toArrow()]).toEqual([101, 102]);

    hooks.dispose();
  });

  test('shorthand form: string props lifted into { expression }', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);

    let result$!: Observable<Column>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Column>(
        {
          '@expr/cel': [{ '@expr/literal': source }, 'x * 2'],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result.toArrow()]).toEqual([2, 4]);

    hooks.dispose();
  });

  test('json() extracts a field; a repeated json(x) is parsed once per row', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const source = Table.fromDocuments([{ raw: '{"a":1,"b":2}' }, { raw: '{"a":10,"b":20}' }]);

    let result$!: Observable<Column>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Column>(
        {
          '@expr/cel': {
            from: { '@expr/literal': source },
            expression: 'json(raw).a + json(raw).b',
          },
        },
        compilationContext,
      );
    });

    const spy = vi.spyOn(JSON, 'parse');
    const result = await firstValueFrom(result$);
    expect([...result.toArrow()].map(Number)).toEqual([3, 30]);
    expect(spy).toHaveBeenCalledTimes(2); // 2 rows × one deduped parse each
    spy.mockRestore();

    hooks.dispose();
  });

  test('re-emits when context value changes', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);
    const k$ = new BehaviorSubject(10);

    let result$!: Observable<Column>;
    hooks.cycle(() => {
      const compile = useCompiler();
      result$ = compile<Column>(
        { '@expr/cel': { from: { '@expr/literal': source }, expression: 'x + k' } },
        new Map([['k', k$]]),
      );
    });

    const first = await firstValueFrom(result$);
    expect([...first.toArrow()]).toEqual([11, 12]);

    k$.next(100);
    const second = await firstValueFrom(result$);
    expect([...second.toArrow()]).toEqual([101, 102]);

    hooks.dispose();
  });
});

describe('CELExpression', () => {
  test('a changed program waits for its replacement source to emit', async () => {
    const { env, context } = await createInstanceEnv(['@expr/cel', '@expr/raw']);
    const slot = new ExpressionSlot<Column>(env);
    onTestFinished(() => {
      slot.dispose();
      context.dispose();
    });
    slot.set({
      '@expr/cel': {
        from: { '@expr/raw': of(Table.fromDocuments([{ x: 1 }])) },
        expression: 'x + 1',
      },
    });
    const values: unknown[] = [];
    const errors: unknown[] = [];
    slot.output$.subscribe({
      next: (column) => values.push([...column.toArrow()]),
      error: (error) => errors.push(error),
    });

    const source$ = new Subject<Table>();
    slot.set({
      '@expr/cel': { from: { '@expr/raw': source$ }, expression: 'y + 1' },
    });
    const pending = { values: [...values], errors: [...errors] };
    source$.next(Table.fromDocuments([{ y: 2 }]));
    source$.next(Table.fromDocuments([{ y: 3 }]));

    expect({ pending, resolved: { values, errors } }).toEqual({
      pending: { values: [[2]], errors: [] },
      resolved: { values: [[2], [3], [4]], errors: [] },
    });
  });

  test('a changed expression or source keeps the other subscribed', async () => {
    const { env, context } = await createInstanceEnv(['@expr/cel', '@expr/get_context']);
    const rows = countedSource(Table.fromDocuments([{ x: 1 }, { x: 2 }]));
    const k = countedSource(10);
    context.set('rows', rows.source$);
    context.set('k', k.source$);
    const from = { '@expr/get_context': 'rows' };
    const instance = env.create('@expr/cel');
    instance.next({ from, expression: 'x + k' });
    const received: unknown[] = [];
    instance.output$.subscribe((column) => received.push([...(column as Column).toArrow()]));
    instance.next({ from, expression: 'x * k' });
    rows.value$.next(Table.fromDocuments([{ x: 3 }]));

    expect({ received, rows: rows.subscriptions(), k: k.subscriptions() }).toEqual({
      received: [[11, 12], [10, 20], [30]],
      rows: 1,
      k: 2,
    });
    instance.dispose();
  });
});
