import { describe, expect, test } from 'vitest';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { secondBuildConstructions } from '../../../../testing/second_build_constructions.ts';
import { buildFieldPredicate, combineTableLocalPredicates } from './table_local_filter.ts';

/**
 * Compact structural view of a predicate node: `ident(x)`, `syntax(sql)`,
 * `param(value:type)`, and `concat<sep>[…]`. Readable enough to assert the
 * predicate wiring (values become params, identifiers stay identifiers)
 * without rendering to a dialect.
 */
function describeNode(node: QueryNode): string {
  if (node.kind === 'binary') {
    const operator = Object.keys(node.body.operator)[0];
    return `${operator}[${describeNode(node.body.left)}, ${describeNode(node.body.right)}]`;
  }
  if (node.kind === 'identifier') {
    return `ident(${String(node.body)})`;
  }
  if (node.kind === 'syntax') {
    return `syntax(${node.text})`;
  }
  if (node.kind === 'param') {
    return `param(${String(node.body.value)}:${node.body.type})`;
  }
  return 'other';
}

describe('buildFieldPredicate', () => {
  test('builds an equality predicate with a typed param, labelled by title', () => {
    const filter = buildFieldPredicate('WorkspaceName', 'Workspace', 'eq', {
      value: 'web',
      type: 'string',
    });
    expect(filter.label).toBe('Workspace = web');
    expect(filter.key).toBe('field:WorkspaceName:eq:web');
    expect(describeNode(filter.predicate)).toBe('equal[ident(WorkspaceName), param(web:string)]');
  });

  test('exclude uses `!=` and `≠`; the key distinguishes operators', () => {
    const filter = buildFieldPredicate('Count', 'Count', 'neq', { value: 42, type: 'int64' });
    expect(filter.label).toBe('Count ≠ 42');
    expect(filter.key).toBe('field:Count:neq:42');
    expect(describeNode(filter.predicate)).toBe('not_equal[ident(Count), param(42:int64)]');
  });
});

describe('combineTableLocalPredicates', () => {
  test('returns undefined for an empty set', () => {
    expect(combineTableLocalPredicates([])).toBeUndefined();
  });

  test('joins the predicates with AND', () => {
    const combined = combineTableLocalPredicates([
      buildFieldPredicate('a', 'A', 'eq', { value: '1', type: 'string' }),
      buildFieldPredicate('b', 'B', 'neq', { value: '2', type: 'string' }),
    ]);
    expect(combined && describeNode(combined)).toBe(
      'and[equal[ident(a), param(1:string)], not_equal[ident(b), param(2:string)]]',
    );
  });
});

test('a filter builds no nodes until its predicate is read', () => {
  expect(
    secondBuildConstructions((run) =>
      buildFieldPredicate('Workspace', 'Workspace', 'eq', { value: `w${run}`, type: 'string' }),
    ),
  ).toEqual([]);
});

test('a predicate on the same column builds its identifier and the comparison over its value, once', () => {
  expect(
    secondBuildConstructions((run) => {
      const filter = buildFieldPredicate('Workspace', 'Workspace', 'eq', {
        value: `w${run}`,
        type: 'string',
      });
      return [filter.predicate, filter.predicate];
    }),
  ).toEqual([
    'binary uncached constructions=1 distinct=1',
    'identifier uncached constructions=1 distinct=1',
    'param uncached constructions=1 distinct=1',
  ]);
});
