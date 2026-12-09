import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { q, type QueryNode } from './query_node.ts';
import { QueryTemplate } from './query_template.ts';
import { NodeContext } from './node_context.ts';
import { mapChildrenIn, rewriteRead, type EnvironmentRewrite } from './template_rewrite.ts';
import { expandInvocations } from './testing/expand_invocations.ts';

/** Renames the identifier `from` to `to` at any depth. */
function rename(from: string, to: string): EnvironmentRewrite {
  const rewrite: EnvironmentRewrite = (node, environment) =>
    node.kind === 'identifier' && node.body === from
      ? q.uncached.ident(to)
      : mapChildrenIn(node, environment, rewrite);
  return rewrite;
}

describe('rewriteRead', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const template = q.template(
    'statement',
    { value: 'expression', columns: { list: 'select_item' } },
    ({ value, columns }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.call('abs', [value])), columns],
        from: tq.ident('t'),
        where: tq.binary(tq.ident('a'), { equal: {} }, value),
      }),
  );
  const ident = (name: string) => q.uncached.ident(name);
  const invocation = template.bind({
    value: ident('x'),
    columns: [q.uncached.selectItem(ident('a')), q.uncached.selectItem(ident('y'))],
  });

  /** The rewrite of `node`, whether it built a bound tree, and its expansion compared with `plain`. */
  function rewritten(node: QueryNode, rewrite: EnvironmentRewrite, plain: QueryNode) {
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const result = rewriteRead(node, NodeContext.empty, rewrite) as QueryNode;
    const built = bound.mock.calls.length > 0;
    bound.mockRestore();
    return {
      result,
      builtBoundTree: built,
      equalsPlain: result.structuralKey === plain.structuralKey,
      expanded: expandInvocations(result),
    };
  }

  it('keeps the invocation when nothing changes', () => {
    expect(rewriteRead(invocation, NodeContext.empty, rename('zz', 'q'))).toBe(invocation);
  });

  it('rewrites fixed nodes and slot values in place of their slots', () => {
    const plain = q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.call('abs', [ident('x')])),
        q.uncached.selectItem(ident('b')),
        q.uncached.selectItem(ident('y')),
      ],
      from: q.uncached.ident('t'),
      where: q.uncached.binary(ident('b'), { equal: {} }, ident('x')),
    });
    const { result, builtBoundTree, equalsPlain, expanded } = rewritten(
      invocation,
      rename('a', 'b'),
      plain,
    );
    expect({
      builtBoundTree,
      equalsPlain,
      expanded,
      keepsTemplate: QueryInvocationNode.is(result) && result.template === template,
    }).toEqual({ builtBoundTree: false, equalsPlain: true, expanded: plain, keepsTemplate: true });
  });

  it('returns the rewritten body when no slot is left', () => {
    const whole = q.template({ value: 'expression' }, ({ value }) => value);
    const result = rewriteRead(
      whole.bind({ value: ident('a') }),
      NodeContext.empty,
      rename('a', 'b'),
    );
    expect(result).toEqual(ident('b'));
  });
});
