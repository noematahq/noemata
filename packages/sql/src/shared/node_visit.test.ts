import { afterEach, describe, expect, it } from 'vitest';
import { disableNodeAccounting, enableNodeAccounting, NodeCounts } from './node_accounting.ts';
import { NodeKinds } from './node_kinds.ts';
import { rewrite, visit, type RewritePass, type VisitPass } from './node_visit.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { q, type QueryExpressionNode, type QueryNode } from './query_node.ts';

/** The names of the placeholders a tree reads, and the kinds of the nodes visited on the way. */
interface Seen {
  placeholders: string[];
  binaries: number;
}

const PLACEHOLDERS: VisitPass<Seen> = {
  name: 'test.placeholders',
  kinds: NodeKinds.placeholder,
  enter: {
    placeholder: (node, { state }) => {
      state.placeholders.push(node.body.name);
    },
    binary: (_node, { state }) => {
      state.binaries++;
    },
  },
};

function placeholders(node: QueryNode): Seen {
  return visit(node, PLACEHOLDERS, { placeholders: [], binaries: 0 });
}

/** The traversal counts of `work`, by pass name. */
function traversals(work: () => void): Record<string, number> {
  const counts = new NodeCounts();
  enableNodeAccounting(counts);
  try {
    work();
  } finally {
    disableNodeAccounting();
  }
  return Object.fromEntries(counts.counts().traversals.map((row) => [row.pass, row.visited]));
}

const x = q.uncached.ident('x');
const y = q.uncached.ident('y');

/** An equality whose right operand is a slot. */
const EQUALS = q.template('expression', { value: 'expression' }, ({ value }, tq) =>
  tq.binary(tq.ident('x'), { equal: {} }, value),
);

/** A call whose arguments are a list slot. */
const CALL = q.template('expression', { args: { list: 'expression' } }, ({ args }, tq) =>
  tq.call('f', args),
);

describe('visit', () => {
  afterEach(() => {
    disableNodeAccounting();
  });

  it('visits only the subtrees that hold a node of the pass kinds', () => {
    const tree = q.uncached.binary(
      q.uncached.binary(x, { add: {} }, y),
      { and: {} },
      q.uncached.binary(q.uncached.placeholder('a', 'int64'), { equal: {} }, x),
    );
    let seen: Seen | undefined;
    const visited = traversals(() => {
      seen = placeholders(tree);
    });
    // The root, its right operand, and the placeholder; the left operand and `x` are skipped.
    expect({ seen, visited }).toEqual({
      seen: { placeholders: ['a'], binaries: 2 },
      visited: { 'test.placeholders': 3 },
    });
  });

  it('reads a slot as its value and an invocation as its prepared body', () => {
    const bound = EQUALS.bind({ value: q.uncached.placeholder('d', 'string') });
    expect(QueryInvocationNode.is(bound)).toBe(true);
    expect(placeholders(bound)).toEqual({ placeholders: ['d'], binaries: 1 });
    expect(placeholders(EQUALS.bind({ value: y }))).toEqual({ placeholders: [], binaries: 0 });
  });

  it('reads a list slot as the elements of its value', () => {
    const bound = CALL.bind({
      args: [q.uncached.placeholder('a', 'int64'), x, q.uncached.placeholder('b', 'int64')],
    });
    expect(placeholders(bound).placeholders).toEqual(['a', 'b']);
  });

  it('skips the children of a node and stops the traversal on request', () => {
    const tree = q.uncached.binary(
      q.uncached.binary(q.uncached.placeholder('a', 'int64'), { equal: {} }, x),
      { and: {} },
      q.uncached.placeholder('b', 'int64'),
    );
    const skipping: VisitPass<string[]> = {
      name: 'test.skip',
      kinds: NodeKinds.placeholder,
      enter: {
        binary: (node, context) => {
          if ('equal' in node.body.operator) {
            context.skip();
          }
        },
        placeholder: (node, { state }) => {
          state.push(node.body.name);
        },
      },
    };
    expect(visit(tree, skipping, [])).toEqual(['b']);
    const stopping: VisitPass<string[]> = {
      name: 'test.stop',
      kinds: NodeKinds.placeholder,
      enter: {
        placeholder: (node, context) => {
          context.state.push(node.body.name);
          context.stop();
        },
      },
    };
    expect(visit(tree, stopping, [])).toEqual(['a']);
  });

  it('enters and leaves the scope of each query level and CTE it visits', () => {
    const inner = q.uncached.select({ items: [q.uncached.selectItem(q.uncached.ident('b'))] });
    const query = q.uncached.select({
      with: { entries: [q.uncached.cte(q.uncached.unqualifiedIdentifier('c'), inner)] },
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.ident('c'),
    });
    /** Each identifier with the depth of the scopes around it. */
    const scoped: VisitPass<{ depth: number; names: string[] }> = {
      name: 'test.scope',
      kinds: NodeKinds.identifier,
      enter: {
        identifier: (node, { state }) => {
          state.names.push(`${String(node.body)}@${state.depth}`);
        },
      },
      scope: {
        enter: (_node, { state }) => {
          state.depth++;
        },
        leave: (_node, { state }) => {
          state.depth--;
        },
      },
    };
    expect(visit(query, scoped, { depth: 0, names: [] })).toEqual({
      depth: 0,
      names: ['b@3', 'a@1', 'c@1'],
    });
  });
});

describe('rewrite', () => {
  /** Replaces each placeholder by the literal 1, and keeps casts without rewriting inside them. */
  const BIND: RewritePass<null> = {
    name: 'test.bind',
    kinds: NodeKinds.placeholder,
    enter: {
      placeholder: () => q.uncached.number(1),
      cast: (node) => node,
    },
  };

  it('returns the input when nothing changes, and keeps unchanged subtrees', () => {
    const unchanged = q.uncached.binary(x, { add: {} }, y);
    const tree = q.uncached.binary(
      unchanged,
      { and: {} },
      q.uncached.binary(q.uncached.placeholder('a', 'int64'), { equal: {} }, x),
    );
    expect(rewrite(unchanged, BIND, null)).toBe(unchanged);
    const rewritten = rewrite(tree, BIND, null) as typeof tree;
    expect(rewritten).not.toBe(tree);
    expect(rewritten.body.left).toBe(unchanged);
    expect(rewritten.body.right).toEqual(q.uncached.binary(q.uncached.number(1), { equal: {} }, x));
  });

  it('keeps a node whose handler returns it, without rewriting below it', () => {
    const cast = q.uncached.cast(q.uncached.placeholder('a', 'int64'), 'string');
    expect(rewrite(cast, BIND, null)).toBe(cast);
  });

  it('rewrites a slot value through the invocation and keeps the template', () => {
    const bound = EQUALS.bind({ value: q.uncached.placeholder('d', 'string') });
    const rewritten = rewrite(bound, BIND, null) as QueryExpressionNode;
    expect(rewritten).toEqual(q.uncached.binary(x, { equal: {} }, q.uncached.number(1)));
    const kept = EQUALS.bind({ value: y });
    expect(rewrite(kept, BIND, null)).toBe(kept);
  });
});
