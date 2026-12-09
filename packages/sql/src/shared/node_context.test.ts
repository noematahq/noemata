import { describe, expect, it } from 'vitest';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { q, type QueryNode, type QueryRenderContext } from './query_node.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { NodeContext } from './node_context.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { RecordingInternedMark } from './testing/recording_interned_mark.ts';

function invocation(node: QueryNode): QueryInvocationNode {
  if (!QueryInvocationNode.is(node)) {
    throw new Error('Expected an invocation node');
  }
  return node;
}

/** The slot node that is the only child of an invocation's prepared body. */
function soleSlot(bound: QueryInvocationNode): QuerySlotNode {
  const [slot] = bound.prepared.children();
  if (!QuerySlotNode.is(slot)) {
    throw new Error('Expected a slot node');
  }
  return slot;
}

describe('NodeContext', () => {
  const absolute = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
  const negated = q.template({ value: 'expression' }, ({ value }, tq) =>
    tq.call('negate', [value]),
  );

  it('resolves a slot against the innermost invocation that declares it', () => {
    const outer = invocation(absolute.bind({ value: q.uncached.ident('a') }));
    const inner = invocation(negated.bind({ value: q.uncached.ident('b') }));
    const outerSlot = soleSlot(outer);
    const environment = NodeContext.empty.enter(outer).enter(inner);
    const fromInner = environment.resolve(soleSlot(inner));
    const fromOuter = environment.resolve(outerSlot);
    expect({
      inner: fromInner?.value,
      innerValueEnvironment: fromInner?.environment.resolve(outerSlot)?.value,
      outer: fromOuter?.value,
      outerValueEnvironment: fromOuter?.environment === NodeContext.empty,
      shadowed: NodeContext.empty
        .enter(outer)
        .enter(invocation(absolute.bind({ value: q.uncached.ident('c') })))
        .resolve(outerSlot)?.value,
      undeclared: NodeContext.empty.enter(inner).resolve(outerSlot),
    }).toEqual({
      inner: q.uncached.ident('b'),
      innerValueEnvironment: q.uncached.ident('a'),
      outer: q.uncached.ident('a'),
      outerValueEnvironment: true,
      shadowed: q.uncached.ident('c'),
      undeclared: undefined,
    });
  });

  it('resolves a placeholder name against the innermost level that declares parameters', () => {
    const level = (context?: QueryRenderContext) =>
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.ident('t'),
        ...(context !== undefined && { context }),
      });
    const scoped = level({ parameters: { suffix: '_1', names: ['_window_start'] } });
    const unsuffixed = level({ parameters: { suffix: '', names: [] } });
    const inScoped = NodeContext.empty.enterLevel(scoped, 'clauses');
    // A subquery level carries no scope and reads the scope of the level around it.
    const inSubquery = inScoped.enterLevel(level(), 'sources');
    const inMarked = inScoped.enterLevel(level({}), 'clauses');
    const inUnsuffixed = inSubquery.enterLevel(unsuffixed, 'clauses');
    // A slot's value takes the names of the level frame it is read in.
    const bound = invocation(
      absolute.bind({ value: q.uncached.placeholder('_window_start', 'int64') }),
    );
    const read = inSubquery.enter(bound).read(soleSlot(bound));
    expect({
      root: NodeContext.empty.lookupParameter('_window_start'),
      scoped: inScoped.lookupParameter('_window_start'),
      unlisted: inScoped.lookupParameter('_deployment_name'),
      subquery: inSubquery.lookupParameter('_window_start'),
      marked: inMarked.lookupParameter('_window_start'),
      unsuffixed: inUnsuffixed.lookupParameter('_window_start'),
      slotValue: read.environment.lookupParameter('_window_start'),
    }).toEqual({
      root: '_window_start',
      scoped: '_window_start_1',
      unlisted: '_deployment_name',
      subquery: '_window_start_1',
      marked: '_window_start_1',
      unsuffixed: '_window_start',
      slotValue: '_window_start_1',
    });
  });

  it('reads a slot inside a level frame without allocating a context', () => {
    const filtered = q.template('statement', { where: 'expression' }, ({ where }, tq) =>
      tq.select({ items: [tq.selectStar()], from: tq.ident('t'), where }),
    );
    const bound = invocation(filtered.bind({ where: q.uncached.ident('a') }));
    const select = bound.prepared;
    if (select.kind !== 'select') {
      throw new Error('Expected a select');
    }
    const slot = select.body.where;
    if (!QuerySlotNode.is(slot)) {
      throw new Error('Expected a slot node');
    }
    const frame = NodeContext.empty.enter(bound).enterLevel(select, 'clauses');
    const first = frame.read(slot);
    const nested = frame.enterLevel(select, 'clauses');
    expect({
      value: first.node.kind,
      sameContext: frame.read(slot).environment === first.environment,
      frame: first.environment.frame === frame,
      outsideInvocation: first.environment.isEmpty,
      nestedFrame: nested.read(slot).environment.frame === nested,
      nestedSameContext: nested.read(slot).environment === nested.read(slot).environment,
    }).toEqual({
      value: 'identifier',
      sameContext: true,
      frame: true,
      outsideInvocation: true,
      nestedFrame: true,
      nestedSameContext: true,
    });
  });

  it('marks a level frame inside an invocation, whose invocation chain holds the frame', () => {
    const filtered = q.template('statement', { where: 'expression' }, ({ where }, tq) =>
      tq.select({ items: [tq.selectStar()], from: tq.ident('t'), where }),
    );
    const value = q.uncached.ident('a');
    const bound = invocation(filtered.bind({ where: value }));
    const select = bound.prepared;
    if (select.kind !== 'select') {
      throw new Error('Expected a select');
    }
    const frame = NodeContext.empty.enter(bound).enterLevel(select, 'clauses');
    const nested = frame.enter(bound).enterLevel(select, 'sources');
    const marked = (context: NodeContext) => {
      const mark = new RecordingInternedMark(q.process);
      context.markInterned(mark);
      return {
        level: QueryNodeBase.markedIn(select, mark),
        value: QueryNodeBase.markedIn(value, mark),
      };
    };
    expect({
      frame: marked(frame),
      invocationInFrame: marked(frame.enter(bound)),
      nested: marked(nested),
      outsideLevels: marked(NodeContext.empty.enter(bound)),
    }).toEqual({
      frame: { level: true, value: true },
      invocationInFrame: { level: true, value: true },
      nested: { level: true, value: true },
      // The template of the invocation marks its body, which is the level.
      outsideLevels: { level: true, value: true },
    });
  });

  it('reads the node in place of a slot or an invocation', () => {
    const value = q.uncached.call('lower', [q.uncached.ident('name')]);
    const node = absolute.bind({ value });
    const bound = invocation(node);
    const slot = soleSlot(bound);
    const body = NodeContext.empty.read(node);
    const resolved = body.environment.read(slot);
    const closed = NodeContext.empty.read(node, () => false);
    // A slot bound to an invocation that the test rejects reads as that invocation, where its arguments read.
    const outer = invocation(negated.bind({ value: node }));
    const throughSlot = NodeContext.empty.enter(outer).read(soleSlot(outer), () => false);
    expect({
      body: body.node === bound.prepared,
      value: resolved.node === value,
      valueEnvironment: resolved.environment === NodeContext.empty,
      unread: closed.node === bound && closed.environment === NodeContext.empty,
      unreadValue: throughSlot.node === bound && throughSlot.environment === NodeContext.empty,
      unbound: NodeContext.empty.read(slot).node === slot,
      leaf: slot.children(),
    }).toEqual({
      body: true,
      value: true,
      valueEnvironment: true,
      unread: true,
      unreadValue: true,
      unbound: true,
      leaf: [],
    });
  });
});
