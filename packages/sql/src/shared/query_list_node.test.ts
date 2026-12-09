import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashBytes128 } from '@noemata/std/murmur_hash3.ts';
import { NodeRead } from './node_read.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import type { QueryListNode } from './query_list_node.ts';
import { q, type QueryNode, type QuerySelectItemNode } from './query_node.ts';
import { QueryNodeText } from './query_node_text.ts';
import { QueryTemplateError } from './query_template_error.ts';
import { substituteSlots } from './substitute_slots.ts';
import { NodeContext } from './node_context.ts';
import { mapChildrenIn } from './template_rewrite.ts';
import { invocationRoot } from './testing/invocation_root.ts';
import { slotSelectTemplate } from './testing/slot_templates.ts';

const ident = (name: string) => q.uncached.ident(name);
const item = (name: string) => q.uncached.selectItem(ident(name));

/** The MurmurHash3 key of `text`, as the key texts hash it. */
function hashText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return hashBytes128(bytes, 0, bytes.length);
}

/** The nodes the select that `node` reads as lists in its `items`, read through its invocations. */
function selectItems(node: QueryNode): QueryNode[] {
  const read = NodeRead.of(node);
  if (!read.is('select')) {
    throw new Error('Expected SELECT');
  }
  return read.list('items').map((item) => item.node);
}

/** `node` as an invocation. */
function invocationOf(node: QueryNode): QueryInvocationNode {
  if (!QueryInvocationNode.is(node)) {
    throw new Error('Expected an invocation');
  }
  return node;
}

/** The keys of `list`. */
function keys(list: QueryListNode) {
  return { exact: list.exactKey, structural: list.structuralKey };
}

describe('QueryListNode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives lists of the same elements the same keys however they were built', () => {
    const [a, b, c] = [ident('a'), ident('b'), ident('c')];
    const literal = keys(q.uncached.nodeList([a, b, c]));
    expect({
      concatenated: keys(q.uncached.nodeList([a]).concat(b, q.uncached.nodeList([c]))),
      chained: keys(q.uncached.nodeList<QueryNode>([]).concat(a).concat(b).concat(c)),
      rebuilt: keys(q.uncached.nodeList([ident('a'), ident('b'), ident('c')])),
      cached: keys(
        q.cached.nodeList([q.cached.ident('a'), q.cached.ident('b'), q.cached.ident('c')]),
      ),
      reordered: q.uncached.nodeList([a, c, b]).exactKey === literal.exact,
      shorter: q.uncached.nodeList([a, b]).exactKey === literal.exact,
    }).toEqual({
      concatenated: literal,
      chained: literal,
      rebuilt: literal,
      cached: literal,
      reordered: false,
      shorter: false,
    });
    expect(literal.structural).toBe(literal.exact);
  });

  it('folds the key of the extended list over the appended elements only', () => {
    const base = q.uncached.nodeList([ident('a'), ident('b')]);
    const [c, d] = [ident('c'), ident('d')];
    const before = [base.exactKey, c.exactKey, d.exactKey];
    const folds = vi.spyOn(QueryNodeText.prototype, 'foldKey');
    const extended = base.concat(c, d);
    const key = extended.exactKey;
    const middle = hashText(`{"node_list":["${before[0]}",{"\\u0000":"${before[1]}"}]}`);
    const step = `{"node_list":["${middle}",{"\\u0000":"${before[2]}"}]}`;
    expect({
      folds: folds.mock.calls.length,
      key: key === hashText(step),
      text: extended.structuralText(),
      empty: q.uncached.nodeList([]).exactKey === hashText('{"node_list":[]}'),
      unchanged: base.concat() === base && base.concat(q.uncached.nodeList([])) === base,
    }).toEqual({ folds: 2, key: true, text: step, empty: true, unchanged: true });
  });

  it('keys a long chain of concatenations without recursing once for each list', () => {
    const elements = Array.from({ length: 3000 }, (_, index) => ident(`c${index}`));
    let chained = q.uncached.nodeList<QueryNode>([]);
    for (const element of elements) {
      chained = chained.concat(element);
    }
    expect(keys(chained)).toEqual(keys(q.uncached.nodeList(elements)));
  });

  it('folds the structural keys of wrapped elements as other nodes do', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const authored = q.uncached.authored(ident('x'), '/a');
    const invocation = absolute.bind({ value: ident('v') });
    const list = q.uncached.nodeList<QueryNode>([authored]).concat(invocation, ident('y'));
    const plain = [ident('x'), q.uncached.call('abs', [ident('v')]), ident('y')];
    expect({
      structural: list.structuralKey === q.uncached.nodeList(plain).structuralKey,
      exact: list.exactKey === q.uncached.nodeList([authored, invocation, ident('y')]).exactKey,
      wrapped: list.exactKey !== list.structuralKey,
      plainExact: list.exactKey === q.uncached.nodeList(plain).exactKey,
    }).toEqual({ structural: true, exact: true, wrapped: true, plainExact: false });
  });

  it('binds a list node into a list slot as the elements it lists', () => {
    const columns = q.uncached.nodeList<QuerySelectItemNode>([item('a')]).concat(item('b'));
    const whole = q.template(
      'statement',
      { columns: { list: 'select_item' }, sorts: { optional: { list: 'sort' } } },
      ({ columns, sorts }, tq) =>
        tq.select({ items: columns, from: tq.ident('t'), order_by: sorts }),
    );
    const sorts = q.uncached.nodeList([q.uncached.sort(ident('a'))]);
    const values = { where: undefined, value: ident('v'), source: ident('t') };
    const spliced = slotSelectTemplate.bind({ ...values, columns });
    const array = slotSelectTemplate.bind({ ...values, columns: [...columns.elements] });
    const bound = invocationRoot(whole.bind({ columns, sorts }));
    if (bound.kind !== 'select') {
      throw new Error('Expected SELECT');
    }
    expect({
      spliced: invocationRoot(spliced),
      structural: spliced.structuralKey === array.structuralKey,
      items: selectItems(spliced),
      whole: bound,
      wholeItems: bound.body.items === columns.body,
      wholeSorts: bound.body.order_by === sorts.body,
    }).toEqual({
      spliced: invocationRoot(array),
      structural: true,
      items: selectItems(array),
      whole: q.uncached.select({
        items: [item('a'), item('b')],
        from: ident('t'),
        order_by: [q.uncached.sort(ident('a'))],
      }),
      wholeItems: true,
      wholeSorts: true,
    });
  });

  it('refuses a list node in a node position', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const list = q.uncached.nodeList([item('x')]);
    const values = { columns: list, where: undefined, value: ident('v'), source: ident('t') };
    const invocation = invocationOf(slotSelectTemplate.bind(values));
    const columns = slotSelectTemplate.slotNodes[0]!;
    // The slot of `columns` read where a node stands.
    const read = () => NodeContext.empty.enter(invocation).read(columns);
    // @ts-expect-error A list node does not fill a node slot.
    expect(() => absolute.bind({ value: list })).toThrow(QueryTemplateError);
    expect(read).toThrow('A slot in a node position is bound to a list or a context.');
  });

  it('returns the same list from a walk that changes no element', () => {
    const list = q.uncached.nodeList([item('a'), item('b')]);
    const inner = q.template('statement', { columns: { list: 'select_item' } }, ({ columns }, tq) =>
      tq.select({ items: columns, from: tq.ident('t') }),
    );
    const outer = q.template('statement', { columns: { list: 'select_item' } }, ({ columns }, tq) =>
      tq.select({ items: [tq.selectStar()], from: inner.nest({ columns }) }),
    );
    const invocation = invocationOf(outer.bind({ columns: list }));
    const bound = invocationRoot<QueryNode>(invocation);
    if (bound.kind !== 'select' || !QueryInvocationNode.is(bound.body.from)) {
      throw new Error('Expected a select from an invocation');
    }
    const environment = NodeContext.empty.enter(invocation);
    expect({
      mapped: list.mapChildren((child) => child, null) === list,
      substituted: substituteSlots(list, NodeContext.empty) === list,
      nested: bound.body.from.arguments[0] === list,
      rewritten:
        mapChildrenIn(invocation.prepared, environment, (node) => node) === invocation.prepared,
      children: list.children(),
      changed: list.mapChildren((child) => (child === list.body[0] ? item('c') : child), null),
    }).toEqual({
      mapped: true,
      substituted: true,
      nested: true,
      rewritten: true,
      children: [item('a'), item('b')],
      changed: q.uncached.nodeList([item('c'), item('b')]),
    });
  });
});
