import { renderedExpression } from '@noemata/clickhouse-sql/rendered_expression.ts';
import type { ClickHouseExpression } from '@noemata/clickhouse-sql/ast.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { print } from '@noemata/clickhouse-sql/print.ts';
import { isNondeterministicFunction } from '@noemata/clickhouse-sql/catalog.ts';
import { holdsPlaceholder } from '@noemata/sql/compile/placeholder_values.ts';
import type {
  RollupInlinePlan,
  RollupInlinePlanner,
  RollupInlinePlanResult,
  RollupInlineState,
  RollupReadRequirement,
  RollupUnfilteredRead,
} from '@noemata/frames/shared/db/resources/rollup_offer.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { forEachExpressionRead } from '../expression_reads.ts';
import { isBareNondeterministic, nondeterministicCallIn } from './nondeterministic_functions.ts';
import {
  conditionalForm,
  filteredRead,
  planAggregate,
  type MeasurePlan,
} from './rollup_measure_plan.ts';
import { readNames } from './rollup_shape.ts';
import { expressionNode, expressionTree } from './rollup_sql.ts';
import { StateKeys } from './stored_states.ts';
import { declaredTableKeys } from './table_definition_keys.ts';

/** The name an inline call is planned under; its planned columns are `__nm_inline__<n>`. */
const INLINE = '__nm_inline';

const NO_REQUIREMENT: RollupReadRequirement = { window: false, within: null, nonNullable: [] };

/**
 * Plans the aggregate calls of one level as unnamed aggregates of the level's
 * view table, as `planAggregate` plans an aggregate scalar of a rollup's
 * table, and keys each planned state by its merge encoding and the definition
 * key of its insert over the table's physical columns (`StateKeys`). The
 * definition keys are those of the declared table (`declaredTableKeys`),
 * which the relation node keeps, so they key the states in the space of the
 * stored states and ignore the stored columns a compiled spec substitutes.
 * The planner keys a row expression of the level with the same declared
 * keys, as the planned offer keys its dimensions and stored conjuncts. A
 * compile builds the planner per level and drops it with the compile.
 */
export class ClickHouseRollupInlinePlanner implements RollupInlinePlanner {
  readonly #relation: ParameterizedViewRelationNode;
  #keys: StateKeys | undefined;

  constructor(relation: ParameterizedViewRelationNode) {
    this.#relation = relation;
  }

  plan(call: NodeRead<QueryExpressionNode>): RollupInlinePlanResult {
    const rendered = renderedExpression(call.wrapped());
    if (rendered.ast === null) {
      return { refused: `\`${rendered.sql}\` is no expression a rollup can read` };
    }
    const planned = this.planned(rendered.ast, rendered.sql);
    return 'refused' in planned
      ? planned
      : { plan: new InlinePlan(planned.plan, planned.states, rendered.ast, this) };
  }

  /** The plan of the call `ast`, written `sql`, with the keys of its states. */
  planned(
    ast: ClickHouseExpression,
    sql: string,
  ): { plan: MeasurePlan; states: readonly RollupInlineState[] } | { refused: string } {
    const relation = this.#relation;
    const planned = planAggregate(relation.cached, INLINE, ast, relation);
    if ('refused' in planned) {
      return { refused: planned.refused.replace(INLINE, `\`${sql}\``) };
    }
    const { plan } = planned;
    const approximated = plan.approximated[0];
    if (approximated !== undefined) {
      const stored = plan.measure.leaves.find((leaf) => leaf.function === approximated);
      return {
        refused: `\`${sql}\`: ${approximated} over a ${stored?.state ?? 'sketch'} state`,
      };
    }
    const keys = (this.#keys ??= tableStateKeys(relation));
    return {
      plan,
      states: plan.columns.map((column) => ({ column: column.name, key: keys.key(column) })),
    };
  }

  /** The builders of the level's view table. */
  get build(): QueryBuilder {
    return this.#relation.cached;
  }

  definitionKey(expression: NodeRead<QueryExpressionNode>): string | undefined {
    // A placeholder of the level holds a value the declared keys would read as the route's.
    if (holdsPlaceholder(expression, clickhouseDialect)) {
      return undefined;
    }
    const declared = declaredTableKeys(this.#relation);
    if ('refused' in declared) {
      return undefined;
    }
    const expanded = declared.keys.expand(expression.wrapped());
    if (
      'refused' in expanded ||
      holdsPlaceholder(expanded.expression, clickhouseDialect) ||
      holdsUnkeyable(expanded.expression)
    ) {
      return undefined;
    }
    return declared.keys.formKey(expanded.expression);
  }
}

/**
 * Whether `expression` holds a subquery, a window, text the dialect only
 * tokenizes, or a call that can return a different value for the same row
 * (see `nondeterministicCallIn`).
 */
function holdsUnkeyable(expression: QueryExpressionNode): boolean {
  let found = false;
  forEachExpressionRead([expression], (read) => {
    if (
      found ||
      read.is('scalar_subquery') ||
      (read.is('in') && 'subquery' in read.node.body.source) ||
      read.is('over') ||
      read.is('window') ||
      read.is('syntax') ||
      (read.is('function_call') && isNondeterministicFunction(leafName(read.node.body.name))) ||
      (read.is('identifier') && isBareNondeterministic(leafName(read.node.body)))
    ) {
      found = true;
      return true;
    }
    return false;
  });
  return found;
}

/** The last part of a name or path. */
function leafName(name: string | readonly string[]): string {
  return typeof name === 'string' ? name : name[name.length - 1]!;
}

/**
 * The plan of one call. A call plans one leaf, whose read reads its stored
 * columns and no series, window bound or cumulative sample chain, so it has
 * no requirement. The read of a conditional call from the states of its form
 * without the condition is planned on the first read of {@link unfiltered}.
 */
class InlinePlan implements RollupInlinePlan {
  readonly states: readonly RollupInlineState[];
  readonly requires = NO_REQUIREMENT;
  readonly #plan: MeasurePlan;
  readonly #ast: ClickHouseExpression;
  readonly #planner: ClickHouseRollupInlinePlanner;
  #unfiltered: RollupUnfilteredRead | { readonly refused: string } | null | undefined;

  constructor(
    plan: MeasurePlan,
    states: readonly RollupInlineState[],
    ast: ClickHouseExpression,
    planner: ClickHouseRollupInlinePlanner,
  ) {
    this.#plan = plan;
    this.states = states;
    this.#ast = ast;
    this.#planner = planner;
  }

  read(renames: ReadonlyMap<string, string>): QueryExpressionNode {
    return this.#plan.read(renames)[0]!.expression;
  }

  get unfiltered(): RollupUnfilteredRead | { readonly refused: string } | null {
    if (this.#unfiltered === undefined) {
      this.#unfiltered = this.#planUnfiltered();
    }
    return this.#unfiltered;
  }

  #planUnfiltered(): RollupUnfilteredRead | { readonly refused: string } | null {
    const form = conditionalForm(this.#ast);
    if (form === undefined) {
      return null;
    }
    const { plain, condition } = form;
    const conditionSQL = print(condition);
    const called = nondeterministicCallIn(condition);
    if (called !== undefined) {
      return {
        refused: `the condition ${conditionSQL} calls ${called}, which can return a different value for each row`,
      };
    }
    const planned = this.#planner.planned(plain, print(plain));
    if ('refused' in planned) {
      return planned;
    }
    const { build } = this.#planner;
    return new UnfilteredRead(
      planned.plan,
      planned.states,
      condition,
      readNames(expressionNode(build, condition)),
      conditionSQL,
      build,
    );
  }
}

/** The read of a conditional call from the states of its form without the condition. */
class UnfilteredRead implements RollupUnfilteredRead {
  readonly states: readonly RollupInlineState[];
  readonly names: ReadonlySet<string>;
  readonly condition: string;
  readonly #plan: MeasurePlan;
  readonly #ast: ClickHouseExpression;
  readonly #build: QueryBuilder;

  constructor(
    plan: MeasurePlan,
    states: readonly RollupInlineState[],
    ast: ClickHouseExpression,
    names: ReadonlySet<string>,
    condition: string,
    build: QueryBuilder,
  ) {
    this.#plan = plan;
    this.states = states;
    this.#ast = ast;
    this.names = names;
    this.condition = condition;
    this.#build = build;
  }

  read(renames: ReadonlyMap<string, string>): QueryExpressionNode {
    const read = expressionTree(this.#plan.read(renames)[0]!.expression);
    return expressionNode(this.#build, filteredRead(read, this.#ast));
  }
}

/** The state keys of `relation`'s declared definition keys, or of structural keys when its spec does not compile. */
export function tableStateKeys(relation: ParameterizedViewRelationNode): StateKeys {
  const keys = declaredTableKeys(relation);
  return new StateKeys('refused' in keys ? undefined : keys.keys);
}
