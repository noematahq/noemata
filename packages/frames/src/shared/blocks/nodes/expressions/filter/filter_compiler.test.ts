import { BehaviorSubject, concat, defer, firstValueFrom, NEVER, of, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import type { Context } from '../../../runtime/context/context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';

function serialize(table: Table): Record<string, unknown>[] {
  return [...table].map((row) => ({ ...row }));
}

describe('@expr/filter', () => {
  test('keeps rows matching the predicate (object form)', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/filter', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/filter': {
            from: { '@expr/literal': source },
            where: 'x > 1',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 2 }, { x: 3 }]);

    hooks.dispose();
  });

  test('keeps rows matching the predicate (tuple form)', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/filter', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/filter': [{ '@expr/literal': source }, { where: 'x > 1' }],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 2 }, { x: 3 }]);

    hooks.dispose();
  });

  test('returns an empty table when no row matches', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/filter', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/filter': {
            from: { '@expr/literal': source },
            where: 'x > 100',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([]);

    hooks.dispose();
  });

  test('returns the full table when every row matches', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/filter', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/filter': {
            from: { '@expr/literal': source },
            where: 'x > 0',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 1 }, { x: 2 }]);

    hooks.dispose();
  });

  test('resolves context-bound identifiers in the predicate', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/filter', '@expr/cel']);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }]);

    // Bind `threshold` in the hooks' surrounding context. `@expr/cel`
    // (invoked by `@expr/filter` under the hood) lex-scans the
    // predicate, finds `threshold` is not a column but is in context,
    // and subscribes to it.
    (hooks.context as Context).set('threshold', new BehaviorSubject<unknown>(2));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/filter': {
            from: { '@expr/literal': source },
            where: 'x > threshold',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 3 }, { x: 4 }]);

    hooks.dispose();
  });
});

describe('@expr/filter instance', () => {
  test('a changed predicate does not re-subscribe the source', async () => {
    const { env } = await createInstanceEnv(['@expr/filter', '@expr/cel', '@expr/raw']);
    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);
    let subscriptions = 0;
    const from = {
      '@expr/raw': defer(() => {
        subscriptions += 1;
        return concat(of(source), NEVER);
      }),
    };
    const instance = env.create('@expr/filter');
    instance.next({ from, where: 'x > 1' });
    const received: Record<string, unknown>[][] = [];
    const subscription = instance.output$.subscribe((table) =>
      received.push(serialize(table as Table)),
    );
    const before = subscriptions;
    instance.next({ from, where: 'x > 2' });

    expect({ received: received.at(-1), renewed: subscriptions - before }).toEqual({
      received: [{ x: 3 }],
      renewed: 0,
    });
    subscription.unsubscribe();
    instance.dispose();
  });
});
