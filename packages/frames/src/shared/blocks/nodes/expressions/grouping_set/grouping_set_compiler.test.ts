import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { CallingThreadInMemoryEngine } from '../../../../db/in_memory_engine.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import {
  TimerangeContext,
  TimerangeEvaluationContext,
  createTimerangeEvaluation,
} from '../../../runtime/timerange_context.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';

/**
 * A compiler env with the frame runtime and the timerange evaluation that
 * `useQuery` reads from context. The engine root provides both in the app.
 */
async function createEnv() {
  const { hooks, context } = await createCompilerEnv([
    '@expr/grouping_set',
    '@expr/literal',
    '@expr/pipeline',
  ]);
  const engineQuery = vi.fn(async (): Promise<Table> => Table.fromArrays({}));
  // The in-memory engine of the DB engine; a spy shows the query reached it.
  const inMemoryEngine = new CallingThreadInMemoryEngine({
    dialect: testDialect.inMemoryStatements.dialect,
    rules: { [testDialect.name]: testDialect.inMemoryTypeRules },
  });
  const executed = vi.spyOn(inMemoryEngine, 'execute');
  const frameRuntime = createMockFrameRuntime({
    engine: { query: engineQuery, inMemoryEngine },
  });
  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));
  return { hooks, context, engineQuery, executed };
}

/** A `GROUPING SETS` result with three named sets. */
function shared(): Table {
  return Table.fromArrays({
    grouping: ['totals', 'by_workflow', 'by_workflow', 'by_cause'],
    WorkflowRef: ['', 'nightly', 'hourly', ''],
    Cause: ['', '', '', 'timeout'],
    runs: [120, 80, 40, 7],
  });
}

function from(table: Table = shared()): Expression {
  return { '@expr/literal': table };
}

function serializeTable(table: Table) {
  return { columns: table.names, rows: [...table].map((row) => ({ ...row })) };
}

async function run(
  hooks: Awaited<ReturnType<typeof createEnv>>['hooks'],
  expression: Expression,
): Promise<Table> {
  let result$!: Observable<Table>;
  hooks.cycle(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    result$ = compile<Table>(expression, compilationContext);
  });
  return firstValueFrom(result$);
}

describe('@expr/grouping_set', () => {
  test('reads one set, dropping the label column', async () => {
    const { hooks, engineQuery, executed } = await createEnv();

    const table = await run(hooks, {
      '@expr/grouping_set': { from: from(), set: 'by_workflow' },
    });

    expect(serializeTable(table)).toEqual({
      columns: ['WorkflowRef', 'Cause', 'runs'],
      rows: [
        { WorkflowRef: 'nightly', Cause: '', runs: 80 },
        { WorkflowRef: 'hourly', Cause: '', runs: 40 },
      ],
    });
    expect(engineQuery).not.toHaveBeenCalled();
    expect(executed).toHaveBeenCalledTimes(1);

    hooks.dispose();
  });

  test('keeps the source columns\u2019 metadata', async () => {
    const { hooks } = await createEnv();
    const described = Table.fromArrays(
      { grouping: ['totals'], runs: [120] },
      { columnMeta: { runs: { format: 'number', label: 'Runs' } } },
    );

    const table = await run(hooks, {
      '@expr/grouping_set': { from: from(described), set: 'totals' },
    });

    expect(table.getChild('runs').meta).toEqual({ format: 'number', label: 'Runs' });

    hooks.dispose();
  });

  test('keeps the source window when the page shows another one', async () => {
    const { hooks, context } = await createEnv();
    const sourceWindow = { start: 1_800_000_000_000, end: 1_800_000_060_000 };
    context.set(TimerangeContext, new BehaviorSubject({ start: 1_000, end: 2_000 }));
    const bucketed = Table.fromArrays({
      grouping: ['per_bucket', 'per_bucket'],
      _time_bucket: [sourceWindow.start, sourceWindow.start + 30_000],
      runs: [1, 2],
    }).withTimeContext({
      window: sourceWindow,
      effective: sourceWindow,
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: '_time_bucket', interval: { value: 30, unit: 'seconds' } },
    });

    const table = await run(hooks, {
      '@expr/grouping_set': { from: from(bucketed), set: 'per_bucket' },
    });

    expect(table.meta.time?.window).toEqual(sourceWindow);

    hooks.dispose();
  });

  test('matches a set name containing a quote', async () => {
    const { hooks } = await createEnv();
    const quoted = Table.fromArrays({ grouping: ["o'clock", 'other'], runs: [1, 2] });

    const table = await run(hooks, {
      '@expr/grouping_set': { from: from(quoted), set: "o'clock" },
    });

    expect(serializeTable(table)).toEqual({ columns: ['runs'], rows: [{ runs: 1 }] });

    hooks.dispose();
  });

  test('tuple form is equivalent', async () => {
    const { hooks } = await createEnv();

    const table = await run(hooks, {
      '@expr/grouping_set': [from(), { set: 'by_cause' }],
    });

    expect(serializeTable(table).rows).toEqual([{ WorkflowRef: '', Cause: 'timeout', runs: 7 }]);

    hooks.dispose();
  });

  test('a `select` body projects the set’s own columns, in memory', async () => {
    const { hooks, engineQuery } = await createEnv();

    const table = await run(hooks, {
      '@expr/grouping_set': {
        from: from(),
        set: 'by_workflow',
        select: ['WorkflowRef', 'runs'],
      },
    });

    expect(serializeTable(table)).toEqual({
      columns: ['WorkflowRef', 'runs'],
      rows: [
        { WorkflowRef: 'nightly', runs: 80 },
        { WorkflowRef: 'hourly', runs: 40 },
      ],
    });
    expect(engineQuery).not.toHaveBeenCalled();

    hooks.dispose();
  });

  test('an `order_by` and `limit` body ranks the set’s rows', async () => {
    const { hooks } = await createEnv();

    const table = await run(hooks, {
      '@expr/grouping_set': {
        from: from(),
        set: 'by_workflow',
        select: ['WorkflowRef', 'runs'],
        order_by: { by: { runs: 'ASC' } },
        limit: 1,
      },
    });

    expect(serializeTable(table).rows).toEqual([{ WorkflowRef: 'hourly', runs: 40 }]);

    hooks.dispose();
  });

  test('a numeric `set` reads the positional form', async () => {
    const { hooks } = await createEnv();
    const positional = Table.fromArrays({
      grouping: ['0', '1', '1'],
      ServiceName: ['', 'checkout', 'cart'],
      total: [9, 6, 3],
    });

    const table = await run(hooks, {
      '@expr/grouping_set': { from: from(positional), set: 1 },
    });

    expect(serializeTable(table).rows).toEqual([
      { ServiceName: 'checkout', total: 6 },
      { ServiceName: 'cart', total: 3 },
    ]);

    hooks.dispose();
  });

  test('reads the label from the column named by `grouping`', async () => {
    const { hooks } = await createEnv();
    const renamed = Table.fromArrays({ set: ['a', 'b'], total: [1, 2] });

    const table = await run(hooks, {
      '@expr/grouping_set': { from: from(renamed), set: 'b', grouping: 'set' },
    });

    expect(serializeTable(table)).toEqual({ columns: ['total'], rows: [{ total: 2 }] });

    hooks.dispose();
  });

  test('fails with the label column name when the source table lacks that column', async () => {
    const { hooks } = await createEnv();
    const plain = Table.fromArrays({ ServiceName: ['checkout'], total: [1] });

    await expect(
      run(hooks, {
        '@expr/grouping_set': { from: from(plain), set: 'by_service' },
      }),
    ).rejects.toThrow(/reads the grouping label from the column `grouping`/);

    hooks.dispose();
  });

  test('reads a set as a pipeline step', async () => {
    const { hooks } = await createEnv();

    const table = await run(hooks, {
      '@expr/pipeline': [from(), { '@expr/grouping_set': { set: 'totals' } }],
    });

    expect(serializeTable(table).rows).toEqual([{ WorkflowRef: '', Cause: '', runs: 120 }]);

    hooks.dispose();
  });
});
