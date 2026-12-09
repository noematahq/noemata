import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { valueKey } from '@noemata/sql/query_node_key.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  COUNT_SHAPE,
  countQuery,
  IDENTITY_SHAPE,
  identityQuery,
  PAGE_SHAPE,
  pageQuery,
} from '../../blocks/pagination/use_paged_query.ts';
import { ROWS_SHAPE, rowsQuery, tableProjection } from '../../blocks/table/table_reducer.ts';
import { FIRST_ROW_SHAPE, firstRowQuery } from '../../blocks/kv/kv_reducer.ts';
import { asExpression } from '../../expressible.ts';
import type { AuthoredStructuredQueryNode } from './authored_structured_query_node.ts';
import { queryDefinitionWalk } from './query_definition_lowering.ts';
import type { QueryShape } from './query_definition_node.ts';

/** A table's projection over the relation expression `source` holds, as `@block/table` builds it. */
const projection = (source: string) =>
  tableProjection(expr('@expr/state', source), new BehaviorSubject(['*']));

const ambient = { timezone: 'UTC', roundTimerange: false } as const;

/** The prepared body `query` binds with each value expression resolved to `values`. */
function preparedOf(query: AuthoredStructuredQueryNode, values: readonly unknown[]) {
  const { node } = query.lower(query.walk.reconstruct(values), ambient, testDialect);
  return QueryInvocationNode.is(node) ? node.prepared : node;
}

describe('the wraps over a table projection', () => {
  const wraps: Array<
    [string, QueryShape, (source: string) => AuthoredStructuredQueryNode, unknown[]]
  > = [
    [
      'identity',
      IDENTITY_SHAPE,
      (source) => identityQuery(projection(source), asExpression(undefined), true),
      [['*'], undefined],
    ],
    [
      'count',
      COUNT_SHAPE,
      (source) => countQuery(projection(source), asExpression(undefined), true),
      [['*'], undefined],
    ],
    [
      'page',
      PAGE_SHAPE,
      (source) =>
        pageQuery(projection(source), asExpression(undefined), of(undefined), of(0), of(50), true),
      [['*'], undefined, undefined, [51, 0]],
    ],
    [
      'rows',
      ROWS_SHAPE,
      (source) => rowsQuery(projection(source), undefined, of(undefined), true),
      [['*'], undefined, undefined],
    ],
    ['first row', FIRST_ROW_SHAPE, (source) => firstRowQuery(expr('@expr/state', source)), []],
  ];

  test.each(wraps)(
    'a %s wrap has the skeleton of its shape definition and binds its lowerings',
    (_, { shape }, wrap, values) => {
      const [first, second] = [wrap('a'), wrap('b')];
      expect({
        skeleton: valueKey(first.walk.skeleton) === valueKey(queryDefinitionWalk(shape).skeleton),
        shared: preparedOf(first, values) === preparedOf(second, values),
      }).toEqual({ skeleton: true, shared: true });
    },
  );

  test('a wrap over a table name keeps its own lowerings', () => {
    const named = () => firstRowQuery({ query: 'spans' });
    expect(preparedOf(named(), [])).not.toBe(preparedOf(named(), []));
  });
});
