import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, type Observable } from 'rxjs';
import { tableFromArrays } from '@uwdata/flechette';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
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

describe('a result carries the window it was fetched for', () => {
  test('a window change never pairs the old rows with the new window', async () => {
    // The stamped time context describes the window the rows cover, and
    // gap-fill grids on it. Reading the result and the context from separate
    // streams pairs whichever arrived last, so a window change emitted the
    // previous result shaped against the new window — a frame of gap-filled,
    // mislabelled rows that a plot renders before the real data lands.
    const context = new Context();
    const zone = new BlockRuntimeZone({
      parent: null,
      onSettle: () => {},
      onInvalidate: () => {},
    });

    // Each execution tags its rows with a generation, so an emission can be
    // traced back to the query that produced it.
    let generation = 0;
    const held: (() => void)[] = [];
    const frameRuntime = createMockFrameRuntime({
      engine: {
        query: vi.fn(async (_query: QueryFragment, _options?: QueryOptions) => {
          generation += 1;
          const gen = generation;
          if (gen > 1) {
            // Hold the second execution open, so the window change is observed
            // while the first result is still the latest one.
            await new Promise<void>((resolve) => held.push(resolve));
          }
          return Table.fromArrow(tableFromArrays({ gen: [gen] }));
        }),
      },
      compileViewQuery: vi.fn((query: QueryNode, _queryContext?: DBQueryContext): CompiledQuery =>
        compileMockNode(query),
      ),
    });

    const registry = createExpressionRegistry();
    await Promise.all(['@expr/literal', '@expr/query'].map((t) => registry.get(t)));
    context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
    context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
    // The engine root seeds this; this env builds a bare `Context`.
    context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));
    const timerange$ = new BehaviorSubject<AbsoluteTimerange>({ start: 1_000_000, end: 2_000_000 });
    context.set(TimerangeContext, timerange$);

    const hooks = new Hooks({ id: 'panel', zone, context });
    let result$!: Observable<Table>;
    hooks.cycle(() => {
      result$ = useQuery('@expr/query', { sql: 'SELECT 1' }, hooks.context);
    });

    const emissions: string[] = [];
    const subscription = result$.subscribe((table) => {
      const row = table.toRecords()[0]!;
      emissions.push(`gen=${row.gen} window=${table.meta.time!.window.start}`);
    });
    await vi.waitFor(() => expect(emissions.length).toBe(1));

    timerange$.next({ start: 8_000_000, end: 9_000_000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    held.forEach((release) => release());
    await vi.waitFor(() => expect(emissions.some((e) => e.startsWith('gen=2'))).toBe(true));

    expect(emissions).toEqual(['gen=1 window=1000000', 'gen=2 window=8000000']);

    subscription.unsubscribe();
    hooks.dispose();
  });
});
