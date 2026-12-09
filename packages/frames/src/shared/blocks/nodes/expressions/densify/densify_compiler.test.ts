import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { runBoundInMemoryPlan, type InMemoryExecutor } from '../../../../db/in_memory_executor.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { evaluateSlotBothWays } from '../../testing/evaluate_both_ways.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';

/** The bucket axis a timeseries result's context points at. */
const BUCKET = '_time_bucket';

function sortRows(rows: Record<string, unknown>[], keys: string[]): Record<string, unknown>[] {
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const av = a[k] as number | string;
      const bv = b[k] as number | string;
      if (av < bv) return -1;
      if (av > bv) return 1;
    }
    return 0;
  });
}

function serialize(table: Table): Record<string, unknown>[] {
  return [...table].map((row) => ({ ...row }));
}

describe('@expr/densify compiler', () => {
  test('routes densification through the executor and cancels pending work on unsubscribe', async () => {
    const { hooks, context } = await createCompilerEnv(['@expr/literal', '@expr/densify']);
    const pending: AbortSignal[] = [];
    const executor = vi.fn<InMemoryExecutor>((plan, tables, { signal, parameters }) => {
      pending.push(signal);
      if (!(plan instanceof SharedInMemoryPlan)) {
        throw new Error('Expected a bound plan');
      }
      return {
        mode: 'worker',
        run: () =>
          pending.length === 1
            ? Promise.resolve(runBoundInMemoryPlan(plan, tables, parameters))
            : new Promise<Table>((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
              }),
      };
    });
    context.set(
      FrameRuntimeContext,
      new BehaviorSubject(createMockFrameRuntime({ inMemoryExecutor: executor })),
    );
    const sparse = Table.fromArrays(
      { t: [0, 1], group: ['a', 'b'], value: [1, 2] },
      { types: { t: int32() } },
    );
    let result$!: Observable<Table>;
    let pending$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useCompiler()<Table>(
        {
          '@expr/densify': {
            from: { '@expr/literal': sparse },
            along: 't',
            by: ['group'],
            fill: 0,
          },
        },
        useReadableContext(),
      );
      pending$ = useCompiler()<Table>(
        {
          '@expr/densify': {
            from: { '@expr/literal': sparse },
            along: 't',
            by: ['group'],
            fill: null,
          },
        },
        useReadableContext(),
      );
    });
    try {
      expect((await firstValueFrom(result$)).toRecords()).toEqual([
        { t: 0, group: 'a', value: 1 },
        { t: 0, group: 'b', value: 0 },
        { t: 1, group: 'a', value: 0 },
        { t: 1, group: 'b', value: 2 },
      ]);
      const subscription = pending$.subscribe();
      expect(executor).toHaveBeenCalledTimes(2);
      expect(pending[1]!.aborted).toBe(false);
      subscription.unsubscribe();
      expect(pending[1]!.aborted).toBe(true);
    } finally {
      hooks.dispose();
    }
  });

  test('fills missing (timestamp, group) combinations with the fill value', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/densify']);

    const sparse = Table.fromDocuments([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 2, group: 'a', value: 3 },
      { [BUCKET]: 1, group: 'b', value: 10 },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/densify': {
            from: { '@expr/literal': sparse },
            along: BUCKET,
            by: ['group'],
            fill: 0,
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(sortRows(serialize(result), [BUCKET, 'group'])).toEqual([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 0, group: 'b', value: 0 },
      { [BUCKET]: 1, group: 'a', value: 0 },
      { [BUCKET]: 1, group: 'b', value: 10 },
      { [BUCKET]: 2, group: 'a', value: 3 },
      { [BUCKET]: 2, group: 'b', value: 0 },
    ]);

    hooks.dispose();
  });

  test('accepts the tuple input form', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/densify']);

    const sparse = Table.fromDocuments([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 1, group: 'b', value: 10 },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/densify': [{ '@expr/literal': sparse }, { along: BUCKET, by: ['group'], fill: 0 }],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(sortRows(serialize(result), [BUCKET, 'group'])).toEqual([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 0, group: 'b', value: 0 },
      { [BUCKET]: 1, group: 'a', value: 0 },
      { [BUCKET]: 1, group: 'b', value: 10 },
    ]);

    hooks.dispose();
  });

  test('defaults fill to null when omitted', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/densify']);

    const sparse = Table.fromDocuments([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 1, group: 'b', value: 10 },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/densify': {
            from: { '@expr/literal': sparse },
            along: BUCKET,
            by: ['group'],
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    const filled = sortRows(serialize(result), [BUCKET, 'group']).find(
      (r) => r[BUCKET] === 0 && r['group'] === 'b',
    );
    expect(filled?.['value']).toBeNull();

    hooks.dispose();
  });

  test('takes no `by` for a single series', async () => {
    const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/densify']);
    const window = { start: 0, end: 3 };
    const sparse = Table.fromArrays(
      { [BUCKET]: [new Date(0), new Date(2)], value: [1, 3] },
      {},
    ).withTimeContext({
      window,
      effective: window,
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: BUCKET, interval: { value: 1, unit: 'milliseconds' } },
    });

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/densify': { from: { '@expr/literal': sparse }, along: BUCKET, fill: 0 },
        },
        compilationContext,
      );
    });

    expect(serialize(await firstValueFrom(result$))).toEqual([
      { [BUCKET]: 0, value: 1 },
      { [BUCKET]: 1, value: 0 },
      { [BUCKET]: 2, value: 3 },
    ]);

    hooks.dispose();
  });
});

describe('@expr/densify evaluation', () => {
  test('evaluate() gives the first value or error of the stream', async () => {
    const { env } = await createInstanceEnv(['@expr/literal', '@expr/densify']);
    const sparse = Table.fromDocuments([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 1, group: 'b', value: 10 },
    ]);
    const densified = (from: unknown) => ({
      '@expr/densify': [{ '@expr/literal': from }, { along: BUCKET, by: ['group'], fill: 0 }],
    });
    const outcomes = await Promise.all([
      evaluateSlotBothWays<Table, Record<string, unknown>[]>(env, densified(sparse), (value) =>
        sortRows(serialize(value), [BUCKET, 'group']),
      ),
      evaluateSlotBothWays(env, densified('not a table')),
    ]);
    expect({ value: outcomes[0], failed: 'error' in outcomes[1] }).toEqual({
      value: {
        value: [
          { [BUCKET]: 0, group: 'a', value: 1 },
          { [BUCKET]: 0, group: 'b', value: 0 },
          { [BUCKET]: 1, group: 'a', value: 0 },
          { [BUCKET]: 1, group: 'b', value: 10 },
        ],
      },
      failed: true,
    });
  });
});
