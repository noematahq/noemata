import { expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { clickhouseDialect } from './dialect.ts';

it('binds each nested scope to its own input column positions', () => {
  const schemas = new Map([
    [
      'ext',
      {
        columns: new Set(['a', 'b']),
        unorderable: new Set<string>(),
        scalar_types: new Map(['a', 'b'].map((name) => [name, scalarValueType('number')])),
      },
    ],
  ]);
  const inner = q.uncached.select({
    from: q.uncached.ident('ext'),
    items: [
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.ident('b')),
        q.uncached.unqualifiedIdentifier('x'),
      ),
      q.uncached.selectItem(q.uncached.ident('a')),
    ],
  });
  const node = q.uncached.select({
    from: q.uncached.aliasedRelation(inner, q.uncached.unqualifiedIdentifier('s')),
    items: [q.uncached.selectItem(q.uncached.ident('x'))],
    where: q.uncached.binary(q.uncached.ident(['s', 'x']), { equal: {} }, q.uncached.number(2)),
  });
  const { plan: result } = planInMemoryQuery(node, schemas, {}, clickhouseDialect);
  const plan = 'in_memory' in result ? inlinedInMemoryFragments(result.in_memory) : result;
  expect(plan).toEqual({
    source: {
      subquery: {
        alias: 's',
        plan: {
          source: {
            external_columns: {
              name: 'ext',
              columns: [{ source: 'b', output: 'x' }],
              projects: true,
              positions: Int32Array.of(1),
            },
          },
          operations: [],
        },
      },
    },
    operations: [
      {
        filter: {
          predicate: {
            compare: {
              operator: 'equal',
              left: { column: { ref: 0 } },
              right: { literal: { value: 2, id: expect.any(Number) } },
              strings: 'utf8',
            },
          },
        },
      },
      { project: { columns: [{ source: 0, output: 'x' }] } },
    ],
  });
  expect(structuredClone(plan)).toEqual(plan);
});
