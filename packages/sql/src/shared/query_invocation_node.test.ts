import { describe, expect, it } from 'vitest';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { q, type QueryNode, type QueryRenderContext } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { unmarkedBodyNodes } from './testing/unmarked_body_nodes.ts';

const ABS = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));

/** A template whose body equals that of {@link ABS}, with slots of another owner. */
const ABS_TWIN = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));

const LEVEL = q.template('statement', { source: 'relation', window: 'context' }, (slots, tq) =>
  tq.select({ items: [tq.selectStar()], from: slots.source, context: slots.window }),
);

/** The interning level of `node`. */
function level(node: unknown): number {
  return QueryNodeBase.internedLevel(node as QueryNode);
}

describe('QueryInvocationNode interning', () => {
  it('interns one invocation per template and arguments with cached builders', () => {
    const store = q.table();
    const column = store.cached.ident('invoked_column');
    const first = store.cached.bind(ABS, { value: column });
    const again = store.cached.bind(ABS, { value: store.cached.ident('invoked_column') });
    const twin = store.cached.bind(ABS_TWIN, { value: column });
    const run = ABS.bind({ value: column });
    const viaUncached = store.uncached.bind(ABS, { value: column });
    expect({
      invocation: QueryInvocationNode.is(first),
      again: again === first,
      level: level(first),
      held: store.holds(first as QueryNode),
      twin: [twin === first, (twin as QueryNode).exactKey === (first as QueryNode).exactKey],
      twinStructure: (twin as QueryNode).structuralKey === (first as QueryNode).structuralKey,
      run: [
        run === first,
        level(run),
        (run as QueryNode).exactKey === (first as QueryNode).exactKey,
      ],
      viaUncached: [viaUncached === first, level(viaUncached)],
    }).toEqual({
      invocation: true,
      again: true,
      level: 2,
      held: true,
      twin: [false, false],
      twinStructure: true,
      run: [false, 0, true],
      viaUncached: [false, 0],
    });
  });

  it('stores an invocation in the table of its builders and reads the chain', () => {
    const store = q.table();
    const host = store.child();
    const constant = q.cached.ident('invoked_constant');
    const inStore = store.cached.bind(ABS, { value: constant });
    const fromHost = host.cached.bind(ABS, { value: constant });
    const hostColumn = host.cached.ident('invoked_host_column');
    const overHost = store.cached.bind(ABS, { value: hostColumn });
    expect({
      inStore: level(inStore),
      hostReadsStore: fromHost === inStore,
      overHost: level(overHost),
      inHost: level(host.cached.bind(ABS, { value: hostColumn })),
    }).toEqual({ inStore: 2, hostReadsStore: true, overHost: 0, inHost: 3 });
  });

  it('builds uncached an invocation whose template or arguments a table may not hold', () => {
    const store = q.table();
    const host = store.child();
    const hostColumn = host.cached.ident('template_host_column');
    const overHost = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, hostColumn]),
    );
    const column = store.cached.ident('derived_column');
    const derived = ABS.derive(ABS.prepared as QueryNode, 'expression');
    const unkeyed = { timezone: new Map() } as unknown as QueryRenderContext;
    const relation = store.cached.ident('context_relation');
    expect({
      heldLevel: [ABS.heldLevel, overHost.heldLevel],
      templateOfHost: level(store.cached.bind(overHost, { value: column })),
      templateInHost: level(host.cached.bind(overHost, { value: column })),
      uncachedArgument: level(store.cached.bind(ABS, { value: q.uncached.ident('loose') })),
      derived: level(derived.bindWith(store.cached, { value: column })),
      unkeyedContext: level(store.cached.bind(LEVEL, { source: relation, window: unkeyed })),
      storeSize: [...store.nodes()].filter(QueryInvocationNode.is).length,
    }).toEqual({
      heldLevel: [0, 3],
      templateOfHost: 0,
      templateInHost: 3,
      uncachedArgument: 0,
      derived: 0,
      unkeyedContext: 0,
      storeSize: 0,
    });
  });

  it('keys a render context argument by its fields', () => {
    const store = q.table();
    const relation = store.cached.ident('keyed_relation');
    const window: QueryRenderContext = { timezone: 'UTC', level: 0 };
    const first = store.cached.bind(LEVEL, { source: relation, window });
    const equal = store.cached.bind(LEVEL, { source: relation, window: { ...window } });
    const other = store.cached.bind(LEVEL, {
      source: relation,
      window: { timezone: 'UTC', level: 1 },
    });
    expect({
      level: level(first),
      equal: equal === first,
      other: other === first,
    }).toEqual({ level: 2, equal: true, other: false });
  });

  it('lets a parent over interned invocations intern', () => {
    const store = q.table();
    const build = () =>
      store.cached.nodeList([
        store.cached.selectItem(store.cached.bind(ABS, { value: store.cached.ident('item_a') })),
        store.cached.selectItem(store.cached.bind(ABS, { value: store.cached.ident('item_b') })),
      ]);
    const first = build();
    expect({ same: build() === first, level: level(first) }).toEqual({ same: true, level: 2 });
  });

  it('takes part in the mark and the release', () => {
    const store = q.table();
    const relation = store.cached.ident('marked_relation');
    const kept = store.cached.bind(ABS, { value: store.cached.ident('marked_kept') });
    const dropped = store.cached.bind(ABS, { value: store.cached.ident('marked_dropped') });
    const list = store.cached.nodeList([store.cached.selectItem(kept)]);
    const constant = q.cached.ident('marked_constant');
    const inProcess = store.cached.bind(ABS, { value: constant });
    const mark = store.mark();
    mark.value([list, relation]);
    const unmarked = unmarkedBodyNodes(store, mark);
    const released = store.release(mark);
    expect({
      unmarked,
      released,
      kept: [store.holds(kept as QueryNode), QueryNodeBase.markedIn(kept as QueryNode, mark)],
      template: ABS.markedIn(mark),
      dropped: store.holds(dropped as QueryNode),
      inProcess: store.holds(inProcess as QueryNode),
      rebuilt: store.cached.bind(ABS, { value: constant }) === inProcess,
    }).toEqual({
      unmarked: [],
      // The dropped invocation, its column, and the invocation over the constant.
      released: 3,
      kept: [true, true],
      template: true,
      dropped: false,
      inProcess: false,
      rebuilt: false,
    });
  });
});
