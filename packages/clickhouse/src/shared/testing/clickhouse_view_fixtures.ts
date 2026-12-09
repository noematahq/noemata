import {
  buildView as buildFixtureView,
  parameterizedRelationOf as fixtureParameterizedRelationOf,
  parameterizedViewOf as fixtureParameterizedViewOf,
  viewTableOf as fixtureViewTableOf,
  type ScalarFixture,
  type ScalarNodeOf,
  type TableFixture,
  type ParameterizedViewOptions,
} from '@noemata/frames/shared/testing/view_fixtures.ts';
import { UNSCOPED, type ViewScope } from '@noemata/frames/shared/view/model/view_scope.ts';
import type {
  ParameterizedViewRelationNode,
  ParameterizedViewNode,
} from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { ViewRelationNode } from '@noemata/frames/shared/view/model/view_relation_node.ts';
import type { ViewExpressionScalarNode } from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from './clickhouse_test_view_dialect.ts';

/** The frames fixture of the same name, built for {@link CLICKHOUSE_TEST_VIEW_DIALECT}. */
export function viewTableOf(alias: string, binding: TableFixture): ViewRelationNode {
  return fixtureViewTableOf(alias, binding, CLICKHOUSE_TEST_VIEW_DIALECT);
}

/** The frames fixture of the same name, built for {@link CLICKHOUSE_TEST_VIEW_DIALECT}. */
export function parameterizedRelationOf<TScalar extends ScalarFixture>(
  alias: string,
  binding: TableFixture<TScalar>,
  scope: ViewScope = UNSCOPED,
): ParameterizedViewRelationNode<ScalarNodeOf<TScalar>> {
  return fixtureParameterizedRelationOf(alias, binding, scope, CLICKHOUSE_TEST_VIEW_DIALECT);
}

/** The frames fixture of the same name, built for {@link CLICKHOUSE_TEST_VIEW_DIALECT}. */
export function parameterizedViewOf<TScalar extends ScalarFixture>(
  tables: Record<string, TableFixture<TScalar>> | ReadonlyMap<string, TableFixture<TScalar>>,
  options: Omit<ParameterizedViewOptions, 'dialect'> = {},
): ParameterizedViewNode<ScalarNodeOf<TScalar>> {
  return fixtureParameterizedViewOf(tables, { ...options, dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
}

/** The frames fixture of the same name, built for {@link CLICKHOUSE_TEST_VIEW_DIALECT}. */
export function buildView(
  input: Omit<Parameters<typeof buildFixtureView>[0], 'dialect'>,
): ParameterizedViewNode<ViewExpressionScalarNode> {
  return buildFixtureView({ ...input, dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
}
