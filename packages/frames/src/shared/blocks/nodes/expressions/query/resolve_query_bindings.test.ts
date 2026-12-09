import { describe, expect, it } from 'vitest';
import { BehaviorSubject, firstValueFrom, Observable } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { Context } from '../../../runtime/context/context.ts';
import { sourceStream } from '../../../runtime/expressions/expression_source.ts';
import { compileMockNode, createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { standaloneStages } from '../../testing/standalone_stages.ts';
import { resolveQueryBindings } from './resolve_query_bindings.ts';

/** A context value whose subscriptions `count` counts. */
function counted(value: unknown, count: { subscriptions: number }): Observable<unknown> {
  const subject = new BehaviorSubject<unknown>(value);
  return new Observable((subscriber) => {
    count.subscriptions++;
    return subject.subscribe(subscriber);
  });
}

describe('resolveQueryBindings', () => {
  it('resolves no value from the context for a route param that the plan binds', async () => {
    const frameRuntime = createMockFrameRuntime({
      routeParams: { svc: 'web' },
      engine: {
        // The compile binds the route's values, as a compile against the routed view does.
        compile: (instance, query) => ({
          ...compileMockNode(query),
          parameters: { ...instance.invocation.parameters },
        }),
      },
    });
    const node = q.uncached.syntax.statement(
      'SELECT * FROM t WHERE svc = {svc:String} AND zone = {zone:String}',
    );
    const [route, zone] = [{ subscriptions: 0 }, { subscriptions: 0 }];
    const context = new Context();
    context.set('svc', counted('web', route));
    context.set('zone', counted('eu', zone));
    const { engine } = frameRuntime;
    const resolved = await firstValueFrom(
      sourceStream(
        resolveQueryBindings({
          tables: new Set(),
          placeholders: node.freePlaceholders(testDialect),
          plan: () => {
            const plan = engine.plan(engine.compileStatement(frameRuntime.frame.view, node, {}), {
              closed: true,
            });
            return { plan, values: plan.values, positions: null };
          },
          context,
          frameRuntime,
          bindingKinds: new Map(),
          stages: standaloneStages(),
        }),
      ),
    );
    expect({
      subscriptions: { route: route.subscriptions, zone: zone.subscriptions },
      holes: resolved.plan.holes,
      values: resolved.values,
    }).toEqual({
      subscriptions: { route: 0, zone: 1 },
      holes: [
        { lookup: { name: 'svc', type: 'String' } },
        { lookup: { name: 'zone', type: 'String' } },
      ],
      values: ['web', 'eu'],
    });
  });

  it('returns the plan values themselves when the context resolves no value', async () => {
    const frameRuntime = createMockFrameRuntime();
    const node = q.uncached.syntax.statement({
      sql: 'SELECT * FROM t LIMIT {n:UInt32}',
      parameters: { n: 5 },
    });
    const { engine } = frameRuntime;
    const plan = engine.plan(engine.compileStatement(frameRuntime.frame.view, node, {}), {
      closed: true,
    });
    const resolved = await firstValueFrom(
      sourceStream(
        resolveQueryBindings({
          tables: new Set(),
          placeholders: node.freePlaceholders(testDialect),
          plan: () => ({ plan, values: plan.values, positions: null }),
          context: new Context(),
          frameRuntime,
          bindingKinds: new Map(),
          stages: standaloneStages(),
        }),
      ),
    );
    expect(resolved.values).toBe(plan.values);
  });
});
