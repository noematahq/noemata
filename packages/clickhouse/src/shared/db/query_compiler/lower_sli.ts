import { NULL, ZERO } from '@noemata/sql/query_literals.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { SLIMeasure } from '@noemata/frames-schema/view/measure/measure.ts';

/** Divides aggregated event counts; absent traffic and invalid counts produce NULL. */
export function lowerSLI(measure: SLIMeasure): QueryExpressionNode {
  const good = q.uncached.ident(measure.good);
  const total = q.uncached.ident(measure.total);
  // Float64 supports finiteness checks and avoids truncating the ratio to a Decimal scale.
  const goodFloat = q.uncached.call('toFloat64', [good]);
  const totalFloat = q.uncached.call('toFloat64', [total]);
  const conditions = [
    q.uncached.call('isFinite', [goodFloat]),
    q.uncached.call('isFinite', [totalFloat]),
    q.uncached.binary(good, { greater_than_or_equal: {} }, ZERO),
    q.uncached.binary(good, { less_than_or_equal: {} }, total),
    q.uncached.binary(total, { greater_than: {} }, ZERO),
  ];
  return q.uncached.case({
    branches: [
      {
        when: conditions.reduce((left, right) => q.uncached.binary(left, { and: {} }, right)),
        then: q.uncached.binary(
          goodFloat,
          { divide: {} },
          q.uncached.call('nullif', [totalFloat, ZERO]),
        ),
      },
    ],
    else: NULL,
  });
}
