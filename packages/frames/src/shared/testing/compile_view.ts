import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { CompileOptions } from '@noemata/sql/compile/compile_query.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import { compileTableSchemaQuery } from '@noemata/sql/compile/compile_table_schema.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import type { QueryExpressionNode, QueryNode } from '@noemata/sql/query_node.ts';
import type { DBQueryContext } from '../db/frame_runtime.ts';
import type { ViewCompiler, ViewCompilerDriver } from '../db/view_compiler.ts';
import type { DBResources } from '../db/resources/db_resources.ts';
import { InstalledResourcesNode } from '../db/resources/installed_resources_node.ts';
import type { QueryLevels } from '../db/level_windows.ts';
import { LevelWindows } from '../db/level_windows.ts';
import { LevelFilters } from '../db/level_filters.ts';
import { LevelShape, ROOT_PLACEHOLDERS } from '../db/level_shape.ts';
import { levelParameters, levelSpec, OWN_TABLE_SPECS } from '../db/level_spec.ts';
import { relationLevelContext } from '../db/lower_view_relation.ts';
import type {
  LoweredParameterizedViewNode,
  ParameterizedViewNode,
} from '../view/model/parameterized_view_node.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { TEST_NODE_HOST } from './test_node_host.ts';
import { testColumnKey, testReadsColumn } from './column_key.ts';

/** No resources are installed on any table. */
export const NARROWS_EVERY_COLUMN: DBResources = discovered(() => NO_INSTALLED_RESOURCES);

/**
 * The discovered resources of each table as `read` returns them, with one
 * node per resources object, as a discovery constructs one node per read.
 */
export function discovered(read: (table: string) => InstalledResources | undefined): DBResources {
  const nodes = new WeakMap<InstalledResources, InstalledResourcesNode>();
  return (table) => {
    const resources = read(table);
    if (resources === undefined) {
      return undefined;
    }
    let node = nodes.get(resources);
    if (node === undefined) {
      node = new InstalledResourcesNode(resources);
      nodes.set(resources, node);
    }
    return node;
  };
}

/** The compile half of a driver over the test dialect, which plans no rollup. */
export const TEST_COMPILER_DRIVER: ViewCompilerDriver = {
  queryDialect: testDialect,
  deployment: 'noemata',
  clusterName: () => 'default',
  resources: {
    columnKey: testColumnKey,
    readsColumn: testReadsColumn,
    rollupOffer() {
      throw new Error('The test compiler driver builds no rollup offer.');
    },
    rollupRawRows() {
      throw new Error('The test compiler driver reads no rollup rows.');
    },
    rollupInlinePlanner() {
      throw new Error('The test compiler driver plans no inline aggregate.');
    },
  },
};

/** A compiler and the view instance a test compiles with it. */
export interface CompilerFixture {
  readonly compiler: ViewCompiler;
  readonly instance: ViewInstanceNode;
}

/** The view instance of `view` bound to no route value, as a test compiles a fixture view. */
export function unroutedInstance(view: ParameterizedViewNode): ViewInstanceNode {
  return new ViewInstanceNode(ViewInvocationNode.unrouted(view), null, TEST_NODE_HOST);
}

/**
 * Compile `query` against `view` in the ClickHouse dialect and render it, as
 * `ViewCompiler.compile` does for a context-free compile: the spec is built
 * from the view, and the view's parameter values are merged under the
 * rendered ones. For tests of the compile passes.
 */
export function compileView(
  query: QueryNode,
  view: LoweredParameterizedViewNode,
  options: CompileOptions = {},
  resources: DBResources = NARROWS_EVERY_COLUMN,
): QueryObject {
  const spec = rootSpec(view, {}, testDialect);
  const { levels, parameters } = queryLevels(view, spec, testDialect);
  const node = compileQuery(query, spec, testDialect, {
    tableFacts: resources,
    ...options,
    levels,
  });
  return renderCompiledQuery({ node, parameters, interning: spec.build.layer }, testDialect);
}

/**
 * Compile `query` against the spec of `view` under `context` in `dialect` and
 * render it, as `ViewCompiler.compile` does.
 */
export function compileInContext(
  query: QueryNode,
  view: LoweredParameterizedViewNode,
  context: DBQueryContext,
  dialect: QueryDialect = testDialect,
): QueryObject {
  const spec = rootSpec(view, context, dialect);
  const { levels, parameters } = queryLevels(view, spec, dialect);
  const node = compileQuery(query, spec, dialect, {
    levels,
    relationContext: relationContexts(view, context),
  });
  return renderCompiledQuery({ node, parameters, interning: spec.build.layer }, dialect);
}

/** The spec of the root level of a query against `view` under `context`, as `ViewCompiler` builds it. */
export function rootSpec(
  view: LoweredParameterizedViewNode,
  context: DBQueryContext,
  dialect: QueryDialect = testDialect,
): ViewSpec {
  const filters = LevelFilters.of(context.filters, dialect);
  const shape = LevelShape.of(context, filters, ROOT_PLACEHOLDERS);
  return {
    ...levelSpec(view, shape, dialect, OWN_TABLE_SPECS),
    parameters: levelParameters(view, context, shape, filters).read,
  };
}

/**
 * The nested-level specs of one query against `view` compiled against
 * `root`, and the parameters they read, as `ViewCompiler` builds them.
 */
export function queryLevels(
  view: LoweredParameterizedViewNode,
  root: ViewSpec,
  dialect: QueryDialect = testDialect,
): QueryLevels {
  return new LevelWindows(dialect).levels(view, root);
}

/**
 * The context a level of a relation of `view`'s tables compiles under in a
 * compile whose root context is `root`, as `ViewCompiler` resolves it.
 */
function relationContexts(
  view: LoweredParameterizedViewNode,
  root: DBQueryContext,
): CompileOptions['relationContext'] {
  return (table, context, reading) => {
    const relation = view.relations.get(table);
    return (
      (relation === undefined
        ? undefined
        : relationLevelContext(relation.viewRelation, context, reading ?? root)) ?? context
    );
  };
}

/** The WHERE of `alias` in the context-free spec of `view`, with the route scope applied. */
export function specWhere(
  view: ParameterizedViewNode,
  alias: string,
  dialect: QueryDialect = testDialect,
): QueryExpressionNode | undefined {
  return rootSpec(view.lower(), {}, dialect).tables.get(alias)?.where;
}

/** Compile and render `tableName`'s schema projection against `view`. */
export function compileSchema(view: LoweredParameterizedViewNode, tableName: string): QueryObject {
  const spec = rootSpec(view, {});
  return renderCompiledQuery(
    {
      node: compileTableSchemaQuery(spec, tableName, testDialect),
      parameters: spec.parameters,
      interning: spec.build.layer,
    },
    testDialect,
  );
}
