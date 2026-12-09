import { defer, of, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { countedSource } from '../../testing/counted_source.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { evaluateSlotBothWays } from '../../testing/evaluate_both_ways.ts';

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

describe('@expr/pipeline', () => {
  test('runs a single operator step over a source', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/filter',
      '@expr/cel',
      '@expr/pipeline',
    ]);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [{ '@expr/literal': source }, { '@expr/filter': { where: 'x > 1' } }],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 2 }, { x: 3 }]);

    hooks.dispose();
  });

  test('composes as an operator: a headless operator list over the injected from', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/filter',
      '@expr/cel',
      '@expr/pipeline',
    ]);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': source },
            {
              '@expr/pipeline': {
                steps: [
                  { '@expr/filter': { where: 'x > 1' } },
                  { '@expr/filter': { where: 'x < 3' } },
                ],
              },
            },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 2 }]);

    hooks.dispose();
  });

  test('threads output of each operator to the next', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/filter',
      '@expr/cel',
      '@expr/pipeline',
    ]);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }, { x: 5 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': source },
            { '@expr/filter': { where: 'x > 1' } },
            { '@expr/filter': { where: 'x < 5' } },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 2 }, { x: 3 }, { x: 4 }]);

    hooks.dispose();
  });

  test('combines filter and densify in a single pipeline', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/filter',
      '@expr/cel',
      '@expr/densify',
      '@expr/pipeline',
    ]);

    const sparse = Table.fromDocuments([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 2, group: 'a', value: 3 },
      { [BUCKET]: 1, group: 'b', value: 10 },
      { [BUCKET]: 2, group: 'b', value: 12 },
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': sparse },
            { '@expr/densify': { along: BUCKET, by: ['group'], fill: 0 } },
            { '@expr/filter': { where: 'group == "a"' } },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(sortRows(serialize(result), [BUCKET])).toEqual([
      { [BUCKET]: 0, group: 'a', value: 1 },
      { [BUCKET]: 1, group: 'a', value: 0 },
      { [BUCKET]: 2, group: 'a', value: 3 },
    ]);

    hooks.dispose();
  });

  test('rewrites a set_context step into a scope over the rest of the chain', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/filter',
      '@expr/cel',
      '@expr/pipeline',
      '@expr/context',
      '@expr/get_context',
      '@expr/set_context',
    ]);

    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': source },
            // Publishes for the rest of the chain: an operator-shaped entry is
            // invoked over the incoming value, capturing the filtered flow.
            {
              '@expr/set_context': {
                entries: { high: { '@expr/filter': { where: 'x > 2' } } },
              },
            },
            // The flow itself passes through the scope step unchanged.
            { '@expr/filter': { where: 'x > 1' } },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(serialize(result)).toEqual([{ x: 2 }, { x: 3 }]);

    hooks.dispose();
  });
});

test('evaluates an explicit set_context source once for entries and the remaining pipeline', async () => {
  const { hooks } = await createCompilerEnv([
    '@expr/literal',
    '@expr/raw',
    '@expr/pipeline',
    '@expr/context',
    '@expr/get_context',
    '@expr/resolve',
  ]);
  let calls = 0;
  const source = defer(() => of(++calls));
  try {
    const result = hooks.cycle(() =>
      useCompiler()(
        {
          '@expr/pipeline': [
            { '@expr/literal': 0 },
            {
              '@expr/set_context': {
                from: { '@expr/raw': source },
                entries: {
                  a: { '@expr/pipeline': { steps: [] } },
                  b: { '@expr/pipeline': { steps: [] } },
                },
              },
            },
            {
              '@expr/pipeline': {
                from: {
                  '@expr/resolve': {
                    a: { '@expr/get_context': 'a' },
                    b: { '@expr/get_context': 'b' },
                  },
                },
                steps: [],
              },
            },
          ],
        },
        useReadableContext(),
      ),
    );
    expect({ value: await firstValueFrom(result), calls }).toEqual({
      value: { a: 1, b: 1 },
      calls: 1,
    });
  } finally {
    hooks.dispose();
  }
});

describe('PipelineExpression', () => {
  test('a changed step re-runs the steps without re-running the head', async () => {
    const { env, context } = await createInstanceEnv([
      '@expr/cel',
      '@expr/filter',
      '@expr/get_context',
      '@expr/literal',
      '@expr/pipeline',
    ]);
    const rows = countedSource(Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]));
    context.set('rows', rows.source$);
    const head = { '@expr/get_context': 'rows' };
    const instance = env.create('@expr/pipeline');
    instance.next([head, { '@expr/filter': { where: 'x > 1' } }]);
    const output$ = instance.output$;
    const received: unknown[] = [];
    const subscription = output$.subscribe((table) => received.push(serialize(table as Table)));
    instance.next([head, { '@expr/filter': { where: 'x > 2' } }]);
    subscription.unsubscribe();

    expect({
      received,
      subscriptions: rows.subscriptions(),
      stable: output$ === instance.output$,
    }).toEqual({
      received: [[{ x: 2 }, { x: 3 }], [{ x: 3 }]],
      subscriptions: 1,
      stable: true,
    });
    instance.dispose();
  });
});

describe('@expr/pipeline evaluation', () => {
  test('evaluate() gives the first value or error of the stream', async () => {
    const { env } = await createInstanceEnv([
      '@expr/literal',
      '@expr/filter',
      '@expr/cel',
      '@expr/pipeline',
    ]);
    const source = Table.fromDocuments([{ x: 1 }, { x: 2 }, { x: 3 }]);
    const outcomes = await Promise.all([
      evaluateSlotBothWays<Table, Record<string, unknown>[]>(
        env,
        {
          '@expr/pipeline': [{ '@expr/literal': source }, { '@expr/filter': { where: 'x > 1' } }],
        },
        serialize,
      ),
      evaluateSlotBothWays(env, {
        '@expr/pipeline': [
          { '@expr/literal': 'not a table' },
          { '@expr/filter': { where: 'x > 1' } },
        ],
      }),
    ]);
    expect({ value: outcomes[0], failed: 'error' in outcomes[1] }).toEqual({
      value: { value: [{ x: 2 }, { x: 3 }] },
      failed: true,
    });
  });
});
