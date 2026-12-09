import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { scalarMeasureDefinition } from '@noemata/frames/shared/view/measure/measure_scalars.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';

/** Projects the raw values needed to diagnose cumulative measures and non-null counter contracts. */
export function cumulativeSamples(alias: string, table: ParameterizedViewRelationNode) {
  const { timeseries, timestamp } = table;
  if (timeseries === undefined || timestamp === undefined) {
    return [];
  }
  const parsed = (node: QueryExpressionNode) => node.parse(clickhouseDialect.context);
  const identity = timeseries.identity.map(parsed);
  if (timeseries.accumulationStart !== undefined) {
    identity.push(parsed(timeseries.accumulationStart));
  }
  return [...table.scalars].flatMap(([measure, scalar]) => {
    const definition = scalarMeasureDefinition(scalar);
    const authored = definition?.definition;
    const body =
      authored === undefined
        ? undefined
        : 'counter' in authored
          ? authored.counter
          : 'distribution' in authored
            ? authored.distribution
            : undefined;
    if (
      body === undefined ||
      (body.temporality !== 'cumulative' && !('nullable' in body && body.nullable === false))
    ) {
      return [];
    }
    const distribution = 'buckets' in body;
    const field = (name: 'value' | 'buckets' | 'bounds') => definition!.operand(name)!;
    const expressions = [
      ['_check_identity', q.uncached.call('tuple', identity)],
      ['_check_time', parsed(timestamp)],
      [
        '_check_input_values',
        distribution ? field('buckets') : q.uncached.call('array', [field('value')]),
      ],
      ['_check_input_bounds', distribution ? field('bounds') : q.uncached.call('array', [])],
    ] as const;
    const where = definition!.operand('where');
    const source = NodeRead.of(structuredQueryToNode({ from: alias }));
    return [
      {
        measure,
        cumulative: body.temporality === 'cumulative',
        nonNullable: 'nullable' in body && body.nullable === false,
        monotonic: 'monotonic' in body && body.monotonic === true,
        samples: q.uncached.select({
          items: expressions.map(([name, expression]) =>
            q.uncached.aliasedSelectItem(
              q.uncached.selectItem(expression),
              q.uncached.unqualifiedIdentifier(name),
            ),
          ),
          from: source.optional('from')?.wrapped(),
          ...(where === undefined ? {} : { where }),
        }),
      },
    ];
  });
}

/** Counts decreases only between unambiguous samples with matching histogram bounds. */
export function cumulativeCheck(samples: QueryFragmentObject): QueryFragmentObject {
  return {
    parameters: samples.parameters,
    sql: `SELECT count() AS samples,
      countIf(_check_variants > 1) AS conflicts,
      sum(_check_nulls) AS nulls,
      countIf(_check_variants = 1 AND _check_previous.3 = 1
        AND _check_bounds = _check_previous.2
        AND arrayExists((c, p) -> c < p, _check_values,
          if(length(_check_values) = length(_check_previous.1), _check_previous.1, _check_values))) AS decreases
    FROM (
      SELECT *, lagInFrame(tuple(_check_values, _check_bounds, _check_variants)) OVER (
        PARTITION BY _check_identity ORDER BY _check_time
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS _check_previous
      FROM (
        SELECT _check_identity, _check_time, any(_check_input_values) AS _check_values,
          any(_check_input_bounds) AS _check_bounds,
          uniqExact(tuple(_check_input_values, _check_input_bounds)) AS _check_variants,
          max(arrayExists(v -> isNull(v), _check_input_values)) AS _check_nulls
        FROM (${samples.sql}) GROUP BY _check_identity, _check_time
      )
    )`,
  };
}
