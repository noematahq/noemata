import { BehaviorSubject, firstValueFrom, from, Subject, switchMap } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { tableFromArrays } from '@uwdata/flechette';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { ExpressionError } from '../../../runtime/engine_errors.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { CompletedWithoutValueError } from '../../../runtime/expressions/expression_source_errors.ts';
import type {
  ExpressionInstance,
  ExpressionInstanceClass,
} from '../../../runtime/expressions/expression_instance.ts';
import {
  createTimerangeEvaluation,
  TimerangeContext,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { innermostErrorMessage } from '../../testing/innermost_error_message.ts';
import { evaluateBothWays } from '../../testing/evaluate_both_ways.ts';
import {
  compileMockNodeForDatabase,
  createMockFrameRuntime,
} from '../../testing/create_mock_db_runtime.ts';

interface Execution {
  sql: string;
  signal: AbortSignal | undefined;
}

/**
 * An instance environment over a mock runtime that records each execution and
 * the type of each child instance a query creates. Executions resolve at once
 * unless `hold` is set.
 */
async function createQueryEnv(options: { hold?: boolean; fail?: boolean } = {}) {
  const { env, context, registry } = await createInstanceEnv([
    '@expr/query',
    '@expr/timeseries_query',
    '@expr/range_query',
    '@expr/unbound_query',
    '@expr/get_context',
    '@expr/literal',
    '@expr/struct/query',
    '@expr/resolve',
  ]);
  const executions: Execution[] = [];
  const frameRuntime = createMockFrameRuntime({
    engine: {
      query: vi.fn((query: QueryFragment, queryOptions?: QueryOptions) => {
        executions.push({ sql: toFragmentObject(query).sql, signal: queryOptions?.signal });
        if (options.fail) {
          return Promise.reject(new Error('query failed'));
        }
        return options.hold
          ? new Promise<Table>(() => {})
          : Promise.resolve(Table.fromArrow(tableFromArrays({ x: Int32Array.from([1]) })));
      }),
    },
    compileViewQuery: compileMockNodeForDatabase,
  });
  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));

  const created: string[] = [];
  /** `base`, recording the types it creates; a slot creates its instance in an environment from `withOwner`. */
  const recordingEnv = (base: ExpressionEnvironment): ExpressionEnvironment => ({
    context: base.context,
    registry: base.registry,
    executions: base.executions,
    telemetry: base.telemetry,
    owner: base.owner,
    batch: base.batch,
    create(type) {
      created.push(type);
      return base.create(type);
    },
    withContext: (other) => base.withContext(other),
    withOwner: (owner) => recordingEnv(base.withOwner(owner)),
  });
  const recording = recordingEnv(env);
  /** A query instance whose children are created through the recording environment. */
  const query = async (type: string): Promise<ExpressionInstance<unknown, Table>> => {
    const Query = (await registry.get(type)) as ExpressionInstanceClass<unknown, Table>;
    return new Query(recording);
  };
  return { query, context, executions, created, frameRuntime };
}

describe('query instances', () => {
  test('an unchanged table binding is not re-created when a value expression changes', async () => {
    const { query: create, context, executions, created } = await createQueryEnv();
    context.set('source', new BehaviorSubject<unknown>(Table.fromArrays({ x: [1, 2] })));
    const from = { '@expr/get_context': 'source' };
    const query = await create('@expr/unbound_query');
    query.next({ from, select: { '@expr/literal': 'x' } });
    const subscription = query.output$.subscribe();
    await vi.waitFor(() => expect(executions).toHaveLength(1));

    query.next({ from, select: { '@expr/literal': 'x AS y' } });
    await vi.waitFor(() => expect(executions).toHaveLength(2));

    expect({ created, sql: executions.map(({ sql }) => sql) }).toEqual({
      created: ['@expr/get_context', '@expr/literal', '@expr/literal'],
      sql: [
        expect.stringContaining('SELECT x FROM __inline_from'),
        expect.stringContaining('SELECT x AS y FROM __inline_from'),
      ],
    });
    subscription.unsubscribe();
    query.dispose();
  });

  test('value positions read the query parts of @expr/struct/query', async () => {
    const { query: create, context, executions } = await createQueryEnv();
    context.set('source', new BehaviorSubject<unknown>(Table.fromArrays({ x: [1, 2] })));
    context.set('bound', new BehaviorSubject<unknown>('x > 0'));
    const query = await create('@expr/unbound_query');
    query.next({
      from: { '@expr/get_context': 'source' },
      select: {
        '@expr/struct/query': { select: ['x', { as: { y: { '@expr/literal': 'x + 1' } } }] },
      },
      where: { '@expr/struct/query': { expression: { '@expr/get_context': 'bound' } } },
    });
    const subscription = query.output$.subscribe();
    await vi.waitFor(() => expect(executions).toHaveLength(1));
    expect(executions[0]!.sql).toContain('SELECT x, x + 1 AS y FROM __inline_from WHERE x > 0');
    subscription.unsubscribe();
    query.dispose();
  });

  test('a timerange change re-executes without rebuilding the pipeline', async () => {
    const { query: create, context, executions, created } = await createQueryEnv();
    const timerange$ = new BehaviorSubject<AbsoluteTimerange>({ start: 1_000, end: 2_000 });
    context.set(TimerangeContext, timerange$);
    context.set('n', new BehaviorSubject<unknown>(1));
    const query = await create('@expr/query');
    query.next({ sql: 'SELECT {n:Int32}' });
    const output$ = query.output$;
    const subscription = output$.subscribe();
    await firstValueFrom(output$);

    timerange$.next({ start: 2_000, end: 3_000 });
    await vi.waitFor(() => expect(executions).toHaveLength(2));

    expect({ created, same: query.output$ === output$ }).toEqual({
      created: [],
      same: true,
    });
    subscription.unsubscribe();
    query.dispose();
  });

  test('disposal unsubscribes the in-flight execution', async () => {
    const { query: create, executions } = await createQueryEnv({ hold: true });
    const query = await create('@expr/unbound_query');
    query.next('SELECT 1');
    const subscription = query.output$.subscribe();
    await vi.waitFor(() => expect(executions).toHaveLength(1));
    expect(executions[0]!.signal?.aborted).toBe(false);

    query.dispose();

    expect(executions[0]!.signal?.aborted).toBe(true);
    subscription.unsubscribe();
  });

  test.each([{ fail: false }, { fail: true }])(
    'evaluate() gives the first value or error of the stream (fail: $fail)',
    async ({ fail }) => {
      const { query: create, context, executions } = await createQueryEnv({ fail });
      context.set('source', new BehaviorSubject<unknown>(Table.fromArrays({ x: [1, 2] })));
      const outcome = await evaluateBothWays(
        () => {
          const query = create('@expr/unbound_query').then((instance) => {
            instance.next({
              from: { '@expr/get_context': 'source' },
              select: { '@expr/literal': 'x' },
            });
            return instance;
          });
          return {
            source: {
              get output$() {
                return from(query).pipe(switchMap((instance) => instance.output$));
              },
              evaluate: () => query.then((instance) => instance.evaluate()),
            },
            dispose: () => void query.then((instance) => instance.dispose()),
          };
        },
        (table) => table.toRecords(),
      );
      expect({
        outcome: 'value' in outcome ? outcome.value : String(outcome.error),
        sql: executions.map(({ sql }) => sql),
      }).toEqual({
        outcome: fail ? expect.stringContaining('query failed') : [{ x: 1 }],
        sql: [
          expect.stringContaining('SELECT x FROM __inline_from'),
          expect.stringContaining('SELECT x FROM __inline_from'),
        ],
      });
    },
  );

  test('disposal aborts the execution that evaluate() started and fails the evaluation', async () => {
    const { query: create, executions } = await createQueryEnv({ hold: true });
    const query = await create('@expr/unbound_query');
    query.next('SELECT 1');
    const evaluation = Promise.resolve(query.evaluate()).catch((error: unknown) => error);
    await vi.waitFor(() => expect(executions).toHaveLength(1));
    const before = executions[0]!.signal?.aborted;

    query.dispose();

    expect({
      before,
      after: executions[0]!.signal?.aborted,
      empty: CompletedWithoutValueError.is(await evaluation),
    }).toEqual({ before: false, after: true, empty: true });
  });
});

describe('authored query errors', () => {
  const unknownFrom = { from: { '@expr/unknown': null }, select: 'x' };
  const unregistered = 'No factory registered for type "@expr/unknown"';

  test.each(['@expr/query', '@expr/timeseries_query', '@expr/range_query'])(
    '%s throws for an unknown expression in `from` from next without a subscriber',
    async (type) => {
      const { query: create, executions } = await createQueryEnv();
      const query = await create(type);
      let thrown: unknown = null;
      try {
        query.next(unknownFrom);
      } catch (error) {
        thrown = error;
      }
      expect({
        attributed: ExpressionError.is(thrown),
        message: innermostErrorMessage(thrown),
        executions,
      }).toEqual({ attributed: true, message: unregistered, executions: [] });
      query.dispose();
    },
  );

  test('delivers the error to the subscriber when the runtime arrives later', async () => {
    const { query: create, context, frameRuntime } = await createQueryEnv();
    const runtime$ = new Subject<FrameRuntime>();
    context.publish(FrameRuntimeContext, runtime$);
    const query = await create('@expr/query');
    query.next(unknownFrom);
    const errors: unknown[] = [];
    const subscription = query.output$.subscribe({ error: (error) => errors.push(error) });
    const before = errors.length;

    runtime$.next(frameRuntime);

    expect({ before, errors: errors.map(innermostErrorMessage) }).toEqual({
      before: 0,
      errors: [unregistered],
    });
    subscription.unsubscribe();
    query.dispose();
  });
});
