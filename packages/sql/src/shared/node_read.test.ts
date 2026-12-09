import { describe, expect, it } from 'vitest';
import { NodeRead } from './node_read.ts';
import { q, type QuerySelectNode } from './query_node.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';

describe('NodeRead', () => {
  const template = q.template(
    'statement',
    {
      columns: { list: 'select_item' },
      where: { optional: 'expression' },
      value: 'expression',
    },
    ({ columns, where, value }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.call('abs', [value])), columns],
        from: tq.ident('t'),
        where,
      }),
  );
  const ident = (name: string) => q.uncached.ident(name);

  it('reads fields, spliced lists, and optional fields through the arguments', () => {
    const invocation = template.bind({
      columns: [q.uncached.selectItem(ident('a')), q.uncached.selectItem(ident('b'))],
      where: undefined,
      value: ident('x'),
    });
    const select = NodeRead.of(invocation) as NodeRead<QuerySelectNode>;
    const items = select.list('items');
    const [first] = items;
    if (first === undefined || !first.is('select_item')) {
      throw new Error('Expected a select item');
    }
    const call = first.field('expression');
    expect({
      kind: select.kind,
      from: select.optional('from')?.node,
      has: { where: select.has('where'), from: select.has('from'), having: select.has('having') },
      where: select.optional('where'),
      items: items.map((item) => item.wrapped().structuralKey),
      firstHoldsSlot: first.node.holdsSlot,
      firstWrapped: QueryInvocationNode.is(first.wrapped()),
      call: call.kind,
    }).toEqual({
      kind: 'select',
      from: ident('t'),
      has: { where: false, from: true, having: false },
      where: undefined,
      items: [
        q.uncached.selectItem(q.uncached.call('abs', [ident('x')])).structuralKey,
        q.uncached.selectItem(ident('a')).structuralKey,
        q.uncached.selectItem(ident('b')).structuralKey,
      ],
      firstHoldsSlot: true,
      firstWrapped: true,
      call: 'function_call',
    });
  });

  it('reads children through the arguments, splicing lists and leaving out absent fields', () => {
    const invocation = template.bind({
      columns: [q.uncached.selectItem(ident('a'))],
      where: undefined,
      value: ident('x'),
    });
    const children = NodeRead.of(invocation).children();
    expect({
      children: children.map((child) => child.structuralKey),
      text: NodeRead.of(invocation).structuralText(),
    }).toEqual({
      children: [
        q.uncached.selectItem(q.uncached.call('abs', [ident('x')])).structuralKey,
        q.uncached.selectItem(ident('a')).structuralKey,
        ident('t').structuralKey,
      ],
      text: q.uncached
        .select({
          items: [
            q.uncached.selectItem(q.uncached.call('abs', [ident('x')])),
            q.uncached.selectItem(ident('a')),
          ],
          from: ident('t'),
        })
        .structuralText(),
    });
  });
});
