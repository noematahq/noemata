import { describe, expect, it } from 'vitest';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { clickhouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['s', 'i']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['s', { value: { string: {} }, nullable: true }],
    ['i', { value: { integer: { bits: 64, signed: true } }, nullable: false }],
  ]),
};

/** `SELECT encode_route_segment(<column>) AS a FROM ext`. */
function encodeQuery(column: string) {
  return structuredQueryToNode({
    from: q.uncached.ident('ext'),
    select: [
      aliasedSelectItem<never, QueryExpressionNode>(
        'a',
        q.uncached.encodeRouteSegment(q.uncached.ident(column)),
      ),
    ],
  });
}

describe('encode_route_segment', () => {
  it('renders as encodeURLComponent with the router-literal marks restored', () => {
    const sql = clickhouseDialect.render(encodeQuery('s')).sql;
    expect(sql).toContain('encodeURLComponent(s)');
    for (const escape of ['%21', '%27', '%28', '%29', '%2A', '%40']) {
      expect(sql).toContain(`'${escape}'`);
    }
  });

  it('plans in memory over a string, nullable when the operand is, and stays remote otherwise', () => {
    const plan = (column: string) =>
      planInMemoryQuery(encodeQuery(column), new Map([['ext', schema]]), {}, clickhouseDialect)
        .plan;
    const planned = plan('s');
    if (!isInMemoryPlan(planned)) {
      throw new Error(planned.remote.reason);
    }
    const compute = planned.in_memory.operations.find((operation) => 'compute' in operation);
    expect(inlinedInMemoryFragments(compute)).toMatchObject({
      compute: {
        columns: [
          {
            type: { value: { string: {} }, nullable: true },
            expression: { encode_route_segment: {} },
          },
        ],
      },
    });
    expect(isInMemoryPlan(plan('i'))).toBe(false);
  });
});
