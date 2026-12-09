import type {
  DefinitionName,
  DefinitionPosition,
} from '@noemata/sql/compile/expand_definitions.ts';
import { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import type { LevelDemandRefusalCode } from '@noemata/sql/compile/level_demand.ts';
import type { LevelTableRead } from '@noemata/sql/compile/level_table_read.ts';
import { selectAliases } from '@noemata/sql/compile/user_query.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import type { NodeRead } from '@noemata/sql/node_read.ts';
import {
  isQueryExpressionNode,
  type QueryBuilder,
  type QueryExpressionNode,
} from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import type { ParameterizedViewRelationNode } from '../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../view/model/view_scalar_node.ts';
import type { CompileResources } from './compile_resources.ts';
import type { PlanCompilation } from './plan_compilation.ts';
import { TIME_BUCKET, TIMESTAMP } from './frame_runtime.ts';
import { conjunctsOf } from './resources/definition_keys.ts';
import { viewTableRef } from './resources/resource_node.ts';

/**
 * Why the record omits a level's demand: the refusal code, or `unexpandable`
 * when a referenced definition cannot expand over the physical table, such
 * as a scalar that evaluates a window function.
 */
export type PlanDemandRefusal = LevelDemandRefusalCode | 'unexpandable';

/**
 * The demand of one level that reads a single view table. Expressions use
 * physical columns expanded through the view table's declared definitions.
 * Each list is de-duplicated and sorted.
 *
 * `view_table` names the view table the level read as `<frame>#<name>`, the
 * frame that holds the table in the compiled view: for an imported table,
 * the importing frame (see {@link planDemandRecord}). A record made before
 * the field existed has no `view_table`.
 */
export type PlanDemandLevel =
  | {
      /** The physical table. */
      readonly table: string;
      readonly view_table?: string;
      /** The timestamp expression, when the view table declares one. */
      readonly timestamp?: string;
      /** The `GROUP BY` elements. */
      readonly group_by: readonly string[];
      /**
       * Conjuncts from the table and route predicates, context filters on the
       * table, and the level's `WHERE` clause.
       */
      readonly where: readonly string[];
      /** The table aggregate scalars the level reads, and the aggregate calls it writes itself. */
      readonly aggregates: readonly string[];
      /** Row scalars and physical columns read outside aggregates. */
      readonly rows: readonly string[];
    }
  | {
      readonly table: string;
      readonly view_table?: string;
      readonly refused: PlanDemandRefusal;
    };

/**
 * The JSON body of a `noemata.db.plan_demand` record: the plan ID and demand
 * for each statement level that reads one view table, in compile order.
 */
export type PlanDemandRecord = {
  readonly plan: string;
  readonly levels: readonly PlanDemandLevel[];
};

/**
 * Builds the demand record for `plan` from the levels in `resources`.
 * Expressions use declared definitions rendered by `dialect`; placeholders
 * remain placeholders. Stored columns and rollups used by the compile do not
 * appear. Levels whose view table is no longer declared are omitted.
 *
 * Each level names its view table by its identity in the compiled view. An
 * imported table uses the import's identity, such as
 * `@claude_code#metrics_sum` for the `metrics_sum` imported from
 * `@claude_code/views/metrics`. The import may define its own predicate,
 * scalars and declarations.
 */
export function planDemandRecord(
  plan: string,
  resources: CompileResources,
  dialect: QueryDialect,
): PlanDemandRecord {
  const levels: PlanDemandLevel[] = [];
  const compilation = resources.levelPlan;
  if (compilation !== undefined) {
    for (const read of resources.levelTables) {
      const demand = levelDemandRecord(read, compilation, dialect);
      if (demand !== undefined) {
        levels.push(demand);
      }
    }
  }
  return { plan, levels };
}

/** Returns a level's demand, or `undefined` if its view table is no longer declared. */
function levelDemandRecord(
  read: LevelTableRead,
  plan: PlanCompilation,
  dialect: QueryDialect,
): PlanDemandLevel | undefined {
  const relation = plan.view.relations.get(read.alias);
  if (relation === undefined) {
    return undefined;
  }
  const table = relation.table;
  const viewTable = viewTableRef(relation.viewRelation);
  const demanded = read.demand();
  if ('refusal' in demanded) {
    return { table, view_table: viewTable, refused: demanded.refusal.code };
  }
  const { demand } = demanded;
  const expansion = new DemandExpansion(read, relation, dialect);
  const where = new Set<string>();
  for (const conjunct of expansion.conjuncts(relation.scopedWhere)) {
    where.add(expansion.table(conjunct));
  }
  for (const filter of plan.levelOf(read.context)?.shape.filters ?? []) {
    if (filter.tables === undefined || filter.tables.includes(read.alias)) {
      for (const conjunct of expansion.conjuncts(filter.predicate)) {
        where.add(expansion.table(conjunct));
      }
    }
  }
  for (const filter of demand.filters) {
    where.add(expansion.level(filter.read));
  }
  const aliases = selectAliases(read.select);
  const groupBy = new Set<string>();
  for (const element of demand.grouping) {
    groupBy.add(expansion.level(element.read, { aliases }));
  }
  const aggregates = new Set<string>();
  for (const name of demand.aggregates) {
    aggregates.add(expansion.table(expansion.build.ident(name)));
  }
  for (const inline of demand.inline.values()) {
    aggregates.add(expansion.level(inline.call));
  }
  const rows = new Set<string>();
  for (const name of demand.rows) {
    rows.add(expansion.table(expansion.build.ident(name)));
  }
  const timestamp =
    relation.timestamp === undefined
      ? undefined
      : expansion.table(QueryNodeBase.parseThrough(relation.timestamp, dialect.context));
  if (expansion.refused) {
    return { table, view_table: viewTable, refused: 'unexpandable' };
  }
  return {
    table,
    view_table: viewTable,
    ...(timestamp !== undefined ? { timestamp } : {}),
    group_by: sorted(groupBy),
    where: sorted(where),
    aggregates: sorted(aggregates),
    rows: sorted(rows),
  };
}

/**
 * Expands level expressions over physical table columns through declared
 * row, aggregate, and time scalars. Level expressions resolve names from the
 * level environment before the table environment.
 */
class DemandExpansion {
  /** Query builder used to create expression nodes. */
  readonly build: QueryBuilder;
  readonly #dialect: QueryDialect;
  /**
   * The interning table of the document that authors the view relation. The
   * renderer uses this table to reference AST fragments kept by declared bodies.
   */
  readonly #interning: QueryInterningTable;
  readonly #table: DefinitionExpander;
  readonly #level: DefinitionExpander;
  /** Whether an expression could not be expanded. */
  refused = false;

  constructor(
    read: LevelTableRead,
    relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    dialect: QueryDialect,
  ) {
    this.#dialect = dialect;
    this.#interning = relation.cached.layer;
    const build = this.#interning.uncached;
    this.build = build;
    const scope = declaredDefinitionScope(relation);
    // Expand time scalars through the declared timestamp.
    for (const name of [TIMESTAMP, TIME_BUCKET]) {
      const scalar = read.table.scalars.get(name);
      if (scalar !== undefined) {
        scope.set(name, { body: scalar.body, column: true });
      }
    }
    const levelScope = new Map<string, DefinitionName>(scope);
    for (const [name, binding] of read.spec.scalars) {
      levelScope.set(name, { body: binding.body });
    }
    const options = {
      parameters: 'keep',
      build,
      table: read.alias,
      subqueries: 'keep',
    } as const;
    this.#table = new DefinitionExpander(scope, dialect, options);
    this.#level = new DefinitionExpander(levelScope, dialect, options);
  }

  /** Returns the parsed top-level `AND` conjuncts of `predicate`. */
  conjuncts(predicate: QueryExpressionNode | undefined): QueryExpressionNode[] {
    return predicate === undefined
      ? []
      : conjunctsOf(QueryNodeBase.parseThrough(predicate, this.#dialect.context));
  }

  /** Renders `node` after expanding its view table definitions. */
  table(node: QueryExpressionNode): string {
    return this.#text(this.#table, node, {});
  }

  /**
   * The text of `read`, an expression of the level read in the level's
   * environment, expanded as it reads outside that environment.
   */
  level(read: NodeRead, position: DefinitionPosition = {}): string {
    const node = read.wrapped();
    if (!isQueryExpressionNode(node)) {
      this.refused = true;
      return '';
    }
    return this.#text(this.#level, node, position);
  }

  #text(
    expander: DefinitionExpander,
    node: QueryExpressionNode,
    position: DefinitionPosition,
  ): string {
    if (this.refused) {
      return '';
    }
    const expanded = expander.expand(node, position);
    if ('refused' in expanded) {
      this.refused = true;
      return '';
    }
    return this.#dialect.render(expanded.expression, { interning: this.#interning }).sql;
  }
}

/**
 * The declared row and aggregate scalars of `relation` by name, as a
 * definition expander resolves them: each row scalar as a column with its
 * body, and each aggregate scalar with its body.
 */
export function declaredDefinitionScope(
  relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
): Map<string, DefinitionName> {
  const declared = relation.preparation.result;
  const scope = new Map<string, DefinitionName>();
  for (const [name, scalar] of declared.scalars) {
    scope.set(name, { body: scalar.body, column: true });
  }
  for (const [name, aggregate] of declared.aggregates) {
    scope.set(name, { body: aggregate.body });
  }
  return scope;
}

function sorted(values: ReadonlySet<string>): readonly string[] {
  return [...values].sort();
}
