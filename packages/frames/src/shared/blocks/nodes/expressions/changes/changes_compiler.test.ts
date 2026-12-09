import { BehaviorSubject, firstValueFrom, of, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { Table } from '@noemata/table/table.ts';
import { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type { ExprChangesInput } from '@noemata/frames-schema/blocks/nodes/expressions/changes/changes_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import { WorkflowRunContext } from '../../../../workflows/runtime/run_context.ts';
import { workflowRunFixture } from '../../../../workflows/runtime/testing/workflow_run_fixture.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { TimerangeContext } from '../../../runtime/timerange_context.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { createInlineExecutor, type InMemoryExecutor } from '../../../../db/in_memory_executor.ts';
import type { InMemoryRunResult } from '../../../../db/in_memory_statement_program.ts';
import {
  EntryRevalidation,
  EntryRevalidationContext,
} from '../../../runtime/context/entry_revalidation.ts';
import { ScopeOverlay } from '../../../runtime/context/scope_overlay.ts';

/** Change detection publishes bound plans, which the executor runs. */
const inlineExecutor = createInlineExecutor();

/** The authored props of `@expr/changes`, without the source slot. */
type ChangesProps = Omit<Extract<ExprChangesInput, { from: unknown }>, 'from'>;

function steppedSeries({ axis = TIME_BUCKET }: { axis?: string } = {}): Table {
  const rows: Record<string, unknown>[] = [];
  for (let t = 0; t < 100; t += 1) {
    rows.push({ [axis]: t * 60_000, requests: t < 60 ? 2 : 12 });
  }
  return Table.fromDocuments(rows);
}

/**
 * A step at t=40 far smaller than the series' own spread and a large one at
 * t=70, so `min_magnitude` has one of each to sort between.
 */
function twoStepSeries(): Table {
  const rows: Record<string, unknown>[] = [];
  for (let t = 0; t < 100; t += 1) {
    rows.push({ [TIME_BUCKET]: t * 60_000, requests: t < 40 ? 2 : t < 70 ? 4 : 60 });
  }
  return Table.fromDocuments(rows);
}

/** The annotated rows of a passthrough result, reduced to their essentials. */
function summarize(table: Table): Record<string, unknown>[] {
  return [...table]
    .filter((row) => row.kind !== null)
    .map((row) => ({
      at: row[TIME_BUCKET],
      kind: row.kind,
      direction: row.direction,
    }));
}

describe('@expr/changes compiler', () => {
  test('detects changes in the standalone object form', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/changes',
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/changes': {
            from: { '@expr/literal': steppedSeries() },
            value: 'requests',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(summarize(result)).toEqual([{ at: 60 * 60_000, kind: 'step', direction: 'up' }]);

    hooks.dispose();
  });

  test('runs as a pipeline operator', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/pipeline',
      '@expr/changes',
    ]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/literal': steppedSeries() },
            { '@expr/changes': { value: 'requests', kinds: ['step'] } },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(summarize(result)).toEqual([{ at: 60 * 60_000, kind: 'step', direction: 'up' }]);

    hooks.dispose();
  });

  test("runs the plan on the frame runtime's in-memory executor", async () => {
    const { hooks, context } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/changes',
    ]);
    const operations: string[][] = [];
    const runtime = createMockFrameRuntime({
      inMemoryExecutor: (plan, tables, options) => {
        operations.push(
          plan instanceof SharedInMemoryPlan
            ? plan.read().operations.map((operation) => Object.keys(operation)[0]!)
            : ['statement'],
        );
        return inlineExecutor(plan, tables, options);
      },
    });
    context.set(FrameRuntimeContext, new BehaviorSubject(runtime));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/changes': {
            from: { '@expr/literal': steppedSeries() },
            value: 'requests',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(summarize(result)).toEqual([{ at: 60 * 60_000, kind: 'step', direction: 'up' }]);
    expect(operations).toEqual([['changes', 'project']]);

    hooks.dispose();
  });

  test('carries every authored option through to the detector', async () => {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/changes',
    ]);

    /** Compile one authored props object and return the rows it produces. */
    async function run(props: ChangesProps): Promise<Record<string, unknown>[]> {
      let result$!: Observable<Table>;
      hooks.cycle(() => {
        const compilationContext = useReadableContext();
        const compile = useCompiler();
        result$ = compile<Table>(
          {
            '@expr/changes': { from: { '@expr/literal': twoStepSeries() }, ...props },
          },
          compilationContext,
        );
      });
      return summarize(await firstValueFrom(result$));
    }

    // Two steps: a small one at t=40 and a large one at t=70. Each option
    // below must change the result, which is what proves it was forwarded
    // rather than dropped at the snake_case boundary.
    expect(await run({ value: 'requests', min_magnitude: 0 })).toHaveLength(2);
    expect(await run({ value: 'requests' })).toHaveLength(1);
    expect(await run({ value: 'requests', min_magnitude: 0, max_changes: 1 })).toHaveLength(1);
    expect(await run({ value: 'requests', min_magnitude: 0, kinds: ['spike', 'dip'] })).toEqual([]);
    // A segment floor wide enough to swallow the first regime moves the
    // boundary rather than removing it.
    expect(
      await run({
        value: 'requests',
        min_magnitude: 0,
        kinds: ['step'],
        min_segment_size: 45,
      }),
    ).toEqual([{ at: 45 * 60_000, kind: 'step', direction: 'up' }]);

    // A clean square wave: removed by the default seasonal adjustment,
    // reported as steps when `seasonality` turns it off.
    const wave: Record<string, unknown>[] = [];
    for (let t = 0; t < 160; t += 1) {
      wave.push({ [TIME_BUCKET]: t * 60_000, requests: t % 20 < 10 ? 2 : 12 });
    }
    async function runWave(props: ChangesProps): Promise<number> {
      let wave$!: Observable<Table>;
      hooks.cycle(() => {
        const compilationContext = useReadableContext();
        const compile = useCompiler();
        wave$ = compile<Table>(
          {
            '@expr/changes': { from: { '@expr/literal': Table.fromDocuments(wave) }, ...props },
          },
          compilationContext,
        );
      });
      return summarize(await firstValueFrom(wave$)).length;
    }
    expect(await runWave({ value: 'requests' })).toBe(0);
    expect(await runWave({ value: 'requests', seasonality: 'none' })).toBeGreaterThan(2);

    // `along` names the axis when it is not one of the standard time columns.
    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/changes': {
            from: { '@expr/literal': steppedSeries({ axis: 'minute' }) },
            value: 'requests',
            along: 'minute',
          },
        },
        compilationContext,
      );
    });
    const alongResult = await firstValueFrom(result$);
    expect(alongResult.names[0]).toBe('minute');
    expect([...alongResult].filter((row) => row.kind !== null)).toHaveLength(1);

    // `as` renames the appended columns.
    let renamed$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      renamed$ = compile<Table>(
        {
          '@expr/changes': {
            from: { '@expr/literal': steppedSeries({ axis: TIME_BUCKET }) },
            value: 'requests',
            as: { kind: 'change_kind' },
          },
        },
        compilationContext,
      );
    });
    const renamed = await firstValueFrom(renamed$);
    expect(renamed.names).toContain('change_kind');
    expect(renamed.names).not.toContain('kind');

    hooks.dispose();
  });
});

describe('@expr/changes provisional clock', () => {
  const MINUTE = 60_000;
  const START = Date.UTC(2026, 0, 1);
  const END = START + 100 * MINUTE;

  /** A one-minute series over a past window whose step has five buckets of trailing evidence. */
  function trailingStepSeries(): Table {
    const rows: Record<string, unknown>[] = [];
    for (let t = 0; t < 100; t += 1) {
      rows.push({ [TIME_BUCKET]: START + t * MINUTE, requests: t < 95 ? 2 : 12 });
    }
    const time: TimeContext = {
      window: { start: START, end: END },
      effective: { start: START, end: END },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: TIME_BUCKET, interval: { value: 1, unit: 'minutes' } },
    };
    return Table.fromDocuments(rows).withTimeContext(time);
  }

  const run = workflowRunFixture();

  async function provisionalFlags(
    seed: (context: { set: (key: unknown, value: unknown) => void }) => void,
  ): Promise<unknown[]> {
    const { hooks, context } = await createCompilerEnv([
      '@expr/literal',
      '@expr/data_table',
      '@expr/changes',
    ]);
    seed(context as { set: (key: unknown, value: unknown) => void });
    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/changes': { from: { '@expr/literal': trailingStepSeries() }, value: 'requests' },
        },
        compilationContext,
      );
    });
    const table = await firstValueFrom(result$);
    hooks.dispose();
    return [...table].filter((row) => row.kind !== null).map((row) => row.provisional);
  }

  test('outside a run the flag follows the wall clock, so a past window is settled', async () => {
    expect(await provisionalFlags(() => {})).toEqual([false]);
  });

  test('inside a run the flag is judged at the occurrence end', async () => {
    const seedRun = (context: { set: (key: unknown, value: unknown) => void }, end: number) => {
      context.set(WorkflowRunContext, new BehaviorSubject(run));
      context.set(TimerangeContext, new BehaviorSubject({ start: END - 5 * MINUTE, end }));
    };
    // Judged at the window's end the trailing evidence is still incomplete;
    // judged one bucket past the last complete one it has all arrived.
    expect(await provisionalFlags((context) => seedRun(context, END))).toEqual([true]);
    expect(await provisionalFlags((context) => seedRun(context, END + MINUTE))).toEqual([false]);
  });
});

describe('@expr/changes execution tracking', () => {
  /** Queues executions until `release(index)` runs them inline and records each signal. */
  function heldExecutor() {
    const signals: AbortSignal[] = [];
    const releases: Array<() => void> = [];
    const executor: InMemoryExecutor = (plan, tables, options) => {
      signals.push(options.signal);
      return {
        mode: 'worker',
        run: () =>
          new Promise<InMemoryRunResult>((resolve) => {
            releases.push(() => resolve(inlineExecutor(plan, tables, options).run()));
          }),
      };
    };
    return { executor, signals, release: (index: number) => releases[index]!() };
  }

  async function createEnv(executor: InMemoryExecutor) {
    const env = await createCompilerEnv(['@expr/get_context', '@expr/data_table', '@expr/changes']);
    env.context.set(
      FrameRuntimeContext,
      new BehaviorSubject(createMockFrameRuntime({ inMemoryExecutor: executor })),
    );
    const series = new BehaviorSubject<unknown>(steppedSeries());
    env.context.set('series', series);
    return { ...env, series };
  }

  const changesOfSeries = {
    '@expr/changes': { from: { '@expr/get_context': 'series' }, value: 'requests' },
  };

  const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  test('aborting the workflow run unsubscribes from a held execution', async () => {
    const { executor, signals } = heldExecutor();
    const { hooks, context } = await createEnv(executor);
    const run = new AbortController();
    context.set(
      WorkflowRunContext,
      new BehaviorSubject(workflowRunFixture({ signal: run.signal })),
    );

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useCompiler()<Table>(changesOfSeries, useReadableContext());
    });
    const subscription = result$.subscribe();
    await nextTick();
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);

    run.abort();
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);

    subscription.unsubscribe();
    hooks.dispose();
  });

  test('a subscription after the workflow run aborts does not start an execution', async () => {
    const { executor, signals } = heldExecutor();
    const { hooks, context } = await createEnv(executor);
    const run = new AbortController();
    run.abort();
    context.set(
      WorkflowRunContext,
      new BehaviorSubject(workflowRunFixture({ signal: run.signal })),
    );

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useCompiler()<Table>(changesOfSeries, useReadableContext());
    });
    const results: Table[] = [];
    const subscription = result$.subscribe((table) => results.push(table));
    await nextTick();
    expect({
      executions: signals.length,
      results: results.length,
      settled: hooks.zone.isSettled(),
    }).toEqual({ executions: 0, results: 0, settled: true });

    subscription.unsubscribe();
    hooks.dispose();
  });

  test('a replacement execution keeps the zone unsettled until its first result', async () => {
    const { executor, release } = heldExecutor();
    const { hooks, series } = await createEnv(executor);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useCompiler()<Table>(changesOfSeries, useReadableContext());
    });
    const results: Table[] = [];
    const subscription = result$.subscribe((table) => results.push(table));
    await nextTick();
    expect(hooks.zone.hasPendingBlockingTasks()).toBe(true);

    release(0);
    await nextTick();
    expect({ results: results.length, settled: hooks.zone.isSettled() }).toEqual({
      results: 1,
      settled: true,
    });

    series.next(steppedSeries());
    await nextTick();
    expect({ results: results.length, settled: hooks.zone.isSettled() }).toEqual({
      results: 1,
      settled: false,
    });

    release(1);
    await nextTick();
    expect({ results: results.length, settled: hooks.zone.isSettled() }).toEqual({
      results: 2,
      settled: true,
    });

    subscription.unsubscribe();
    hooks.dispose();
  });

  test('an extend entry waits for its replacement execution to return a result', async () => {
    const { executor, release } = heldExecutor();
    const { hooks, context, series } = await createEnv(executor);
    const entry = new EntryRevalidation();
    const executions: Promise<void>[] = [];
    entry.attach({ revalidate: (finished) => executions.push(finished) });
    const scoped = new ScopeOverlay(context, new Map([[EntryRevalidationContext, of(entry)]]));

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useCompiler()<Table>(changesOfSeries, scoped);
    });
    const subscription = result$.subscribe();
    await nextTick();
    expect(hooks.zone.hasPendingBlockingTasks()).toBe(false);
    release(0);
    await nextTick();
    expect({ executions: executions.length, hasResult: entry.hasResult }).toEqual({
      executions: 0,
      hasResult: true,
    });

    series.next(steppedSeries());
    await nextTick();
    expect(executions).toHaveLength(1);
    let finished = false;
    void executions[0]!.then(() => {
      finished = true;
    });
    await nextTick();
    expect(finished).toBe(false);

    release(1);
    await nextTick();
    expect(finished).toBe(true);

    subscription.unsubscribe();
    hooks.dispose();
  });
});
