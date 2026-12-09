import { expect, test } from 'vitest';
import { q, type QueryNode } from './query_node.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { queryTemplate } from './query_template.ts';

test('a node is closed when nothing in it takes a value from a compile', () => {
  const template = queryTemplate({ value: 'expression' }, ({ value }, tq) =>
    tq.call('lower', [value]),
  );
  const literal = q.uncached.string('checkout');
  const param = q.uncached.param('service', 'checkout', 'string');
  const nodes = {
    cachedLiteral: q.cached.string('checkout'),
    uncachedLiteral: literal,
    param,
    callOverLiteral: q.uncached.call('lower', [literal]),
    callOverParam: q.uncached.call('lower', [param]),
    text: q.uncached.syntax.expression('a + 1'),
    textWithParameters: q.uncached.syntax.expression({
      sql: 'a + {n:UInt8}',
      parameters: { n: 1 },
    }),
    textWithContext: q.uncached.syntax.statement('SELECT 1', {}),
    select: q.uncached.select({ items: [q.uncached.selectItem(literal)] }),
    subquery: q.uncached.select({ items: [q.uncached.selectItem(literal)], context: {} }),
    windowedSelect: q.uncached.select({
      items: [q.uncached.selectItem(literal)],
      context: { timerange: { start: 0, end: 1 } },
    }),
    slot: prepared(template.bind({ value: literal })),
    invocation: template.bind({ value: literal }),
    invocationOverParam: template.bind({ value: param }),
  };
  expect(
    Object.fromEntries(Object.entries(nodes).map(([name, node]) => [name, node.closed])),
  ).toEqual({
    cachedLiteral: true,
    uncachedLiteral: true,
    param: false,
    callOverLiteral: true,
    callOverParam: false,
    text: true,
    textWithParameters: false,
    textWithContext: false,
    select: true,
    subquery: true,
    windowedSelect: false,
    slot: false,
    invocation: true,
    invocationOverParam: false,
  });
});

/** The prepared body of the template `node` invokes. */
function prepared(node: unknown): QueryNode {
  if (!QueryInvocationNode.is(node)) {
    throw new TypeError('A template bind returns an invocation.');
  }
  return node.prepared;
}
