import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, type Observable } from 'rxjs';
import { tableFromArrays } from '@uwdata/flechette';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type {
  AbsoluteTimerange,
  RelativeTimerange,
} from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBQueryContext, FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { QueryOptions } from '../../../../db/query_options.ts';
import { Context } from '../../../runtime/context/context.ts';
import { BlockRuntimeZone } from '../../../runtime/zone/zone.ts';
import { Hooks } from '../../../runtime/hooks/hooks.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import {
  createTimerangeEvaluation,
  TimerangeContext,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import { createExpressionRegistry } from '../../../registry/create_expression_registry.ts';
import { createMockFrameRuntime, compileMockNode } from '../../testing/create_mock_db_runtime.ts';
import { useQuery } from './use_query.ts';

/** An `@expr/unbound_query` whose window is relative, so it resolves against `now`. */
const RELATIVE = { sql: 'SELECT 1', timerange: { start: 'now-1h' } } as const;

/** Records the window every compiled query resolved to. */
async function createEnv() {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const windows: (AbsoluteTimerange | undefined)[] = [];
  const frameRuntime = createMockFrameRuntime({
    engine: {
      query: vi.fn(async (_q: QueryFragment, _o?: QueryOptions) =>
        Table.fromArrow(tableFromArrays({ x: [1] })),
      ),
    },
    compileViewQuery: vi.fn((query: QueryNode, queryContext?: DBQueryContext): CompiledQuery => {
      windows.push(queryContext?.timerange);
      return compileMockNode(query);
    }),
  });
  const registry = createExpressionRegistry();
  await Promise.all(['@expr/literal', '@expr/query'].map((t) => registry.get(t)));
  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
  const timerange$ = new BehaviorSubject<RelativeTimerange>(window(5_000_000));
  context.set(TimerangeContext, timerange$);
  // `@block/frame` binds one of these beside the window it seeds; every query
  // beneath the frame reads this same instance.
  const evaluation = createTimerangeEvaluation();
  context.set(TimerangeEvaluationContext, new BehaviorSubject(evaluation));
  return { context, zone, windows, timerange$, evaluation };
}

/** Render `RELATIVE` in its own hooks scope and wait for it to compile. */
async function renderQuery(
  context: Context,
  zone: BlockRuntimeZone,
  id: string,
  windows: unknown[],
) {
  const hooks = new Hooks({ id, zone, context });
  let result$!: Observable<Table>;
  hooks.cycle(() => {
    result$ = useQuery('@expr/unbound_query', RELATIVE, hooks.context);
  });
  const before = windows.length;
  const subscription = result$.subscribe();
  await vi.waitFor(() => expect(windows.length).toBeGreaterThan(before));
  return { hooks, subscription };
}

function distinctWindows(windows: (AbsoluteTimerange | undefined)[]): string[] {
  return [...new Set(windows.map((w) => `${w?.start}-${w?.end}`))];
}

/** A "last hour" window as a timerange publisher emits it. */
function window(now: number): RelativeTimerange {
  return { start: now - 3_600_000, end: now, from: 'now-1h', to: 'now' };
}

describe('a relative bound resolves against the scope evaluation instant', () => {
  // `RELATIVE`'s `now-1h` resolves to absolute ms that ride in the query's bound
  // parameters, so the instant it resolves against decides whether two reads of
  // one query are one execution or two. It is seeded when the scope opens and
  // only moves when the picker invalidates it — never off a reader's own clock.

  test('two panels running the same query describe the same window', async () => {
    const { context, zone, windows } = await createEnv();
    const nowSpy = vi.spyOn(Date, 'now');

    // The sibling renders a minute later. Were it to read its own clock, the
    // identical query these describe could never collapse onto one execution.
    nowSpy.mockReturnValue(5_060_000);
    const a = await renderQuery(context, zone, 'a', windows);
    nowSpy.mockReturnValue(5_120_000);
    const b = await renderQuery(context, zone, 'b', windows);
    nowSpy.mockRestore();

    expect(distinctWindows(windows)).toHaveLength(1);

    a.subscription.unsubscribe();
    b.subscription.unsubscribe();
    a.hooks.dispose();
    b.hooks.dispose();
  });

  test('a block that remounts keeps the window it had', async () => {
    // A tab switch or a suspend/resume is not a change the user made to the
    // window, so it must not move it.
    const { context, zone, windows } = await createEnv();
    const nowSpy = vi.spyOn(Date, 'now');

    nowSpy.mockReturnValue(7_000_000);
    const first = await renderQuery(context, zone, 'c', windows);
    first.subscription.unsubscribe();
    first.hooks.dispose();

    nowSpy.mockReturnValue(7_180_000);
    const second = await renderQuery(context, zone, 'c', windows);
    nowSpy.mockRestore();

    expect(distinctWindows(windows)).toHaveLength(1);

    second.subscription.unsubscribe();
    second.hooks.dispose();
  });

  test('publishing a window without invalidating keeps the instant', async () => {
    // The window and the instant it was evaluated at move independently: a
    // republished window is not by itself a new "now".
    const { context, zone, windows, timerange$ } = await createEnv();
    const rendered = await renderQuery(context, zone, 'd', windows);
    const before = windows.length;

    timerange$.next(window(3_000_000));
    await vi.waitFor(() => expect(windows.length).toBeGreaterThan(before));

    expect(distinctWindows(windows)).toHaveLength(1);

    rendered.subscription.unsubscribe();
    rendered.hooks.dispose();
  });
});
