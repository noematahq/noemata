import type {
  InstalledResources,
  InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import type {
  ResourceUse,
  RollupEdges,
  RollupRefusalCode,
} from '@noemata/db/resources/resource_use.ts';
import {
  DefinitionExpander,
  type DefinitionScope,
} from '@noemata/sql/compile/expand_definitions.ts';
import { UndeclaredColumnError } from '@noemata/sql/compile/compile_errors.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { intervalNodeUnit } from '@noemata/sql/query_interval.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import type { TimeInterval, TimeUnit } from '@noemata/std/timerange/timerange_types.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import { ViewInstanceNode } from '../../view/model/view_instance_node.ts';
import type { ViewRelationNode } from '../../view/model/view_relation_node.ts';
import type { ViewExpressionScalarNode } from '../../view/model/view_scalar_node.ts';
import { TIME_BUCKET, TIMESTAMP, type DBQueryContext } from '../frame_runtime.ts';
import { LevelFilters } from '../level_filters.ts';
import { levelValues } from '../level_shape.ts';
import {
  declaredDefinitionScope,
  type PlanDemandLevel,
  type PlanDemandRefusal,
} from '../plan_demand_record.ts';
import { tableSpecs } from '../table_specs.ts';
import { ViewCompiler, type ViewCompilerDriver } from '../view_compiler.ts';
import { DeclaredNameFold } from './declared_name_fold.ts';
import { conjunctsOf, definitionKey } from './definition_keys.ts';
import { InstalledResourcesNode } from './installed_resources_node.ts';
import { PlanDemandWindowError } from './plan_demand_analysis_errors.ts';
import { reachableBindings } from './relation_resources.ts';
import type { DBResourceDriver } from './resource_driver.ts';
import { viewTableRef, type ResourceNode } from './resource_node.ts';
import { rollupOffer } from './rollup_offer.ts';

/**
 * The compiler and installed-resource services used to analyze demand.
 */
export type PlanDemandDriver = ViewCompilerDriver & {
  readonly resources: Pick<DBResourceDriver, 'installedRollups' | 'installedColumn'>;
};

/**
 * The group's time range in epoch milliseconds, given as start/end or as a
 * length ending at `end`.
 */
export type DemandWindow =
  | { readonly start: number; readonly end: number }
  | { readonly lengthMs: number; readonly end: number };

/** Recorded levels with the same bucket width and time range. */
export interface PlanDemandLevelGroup {
  readonly levels: readonly PlanDemandLevel[];
  /** Time-bucket width in milliseconds, or `null` when the levels have no time bucket. */
  readonly bucketMs: number | null;
  /**
   * The time range the levels compile under, or `null` for executions
   * without a window, such as statements over system tables or without
   * bounds. A level without a window compiles under a context without a time
   * range (see {@link analyzePlanDemand}).
   */
  readonly window: DemandWindow | null;
}

/** Inputs to {@link analyzePlanDemand}. */
export interface PlanDemandAnalysisInput {
  /**
   * Compiler services and installed resource shapes for each candidate
   * declaration.
   */
  readonly driver: PlanDemandDriver;
  /**
   * The view instance whose reachable `rollup` and `column` declarations are
   * analyzed. To include disabled or file-less declarations, resolve the view
   * from a store whose injected overrides enable or add them.
   */
  readonly instance: ViewInstanceNode;
  /**
   * The refs, `<resources file>#<key>`, of the candidate declarations to
   * analyze, or `null` for every candidate.
   */
  readonly declarations: ReadonlySet<string> | null;
  readonly groups: readonly PlanDemandLevelGroup[];
}

/**
 * Why a declaration does not answer a level. Rollup refusal codes come from
 * compilation; the analysis also reports:
 *
 * - `not_candidate`: the level does not hold a conjunct of the predicate of
 *   the view table the declaration compiles over.
 * - `not_installable`: installation refuses the declaration or a variant.
 * - `not_read`: the compile did not read the declaration's resource and
 *   reported no refusal for it.
 * - `disabled`: the declaration is disabled, and a compile reads only enabled
 *   declarations.
 * - `not_reachable`: routing does not reach the declaration from the view
 *   table the level read, such as a declaration on a table derived from it.
 * - `no_view_table`: no table of the view is the declaration's view table or
 *   holds it in its chain of bases.
 */
export type DemandSkipCode =
  | RollupRefusalCode
  | 'not_candidate'
  | 'not_installable'
  | 'not_read'
  | 'disabled'
  | 'not_reachable'
  | 'no_view_table';

/** A reason a declaration does not answer a level. */
export interface DemandSkip {
  /** The key of the rollup variant the reason applies to, or `null` for the whole declaration. */
  readonly variant: string | null;
  readonly code: DemandSkipCode;
  readonly reason: string;
}

/**
 * The resource a level reads: a selected rollup variant with its grain and
 * raw-row window edges, or a stored column.
 */
export type DemandAnswer =
  | {
      readonly rollup: {
        readonly variant: string;
        readonly grain_ms: number;
        readonly edges: RollupEdges;
      };
    }
  | { readonly stored_column: { readonly column: string } };

/** Whether one candidate declaration answers a level, and why it does not. */
export type DeclarationDemandAnalysis = {
  /** The declaration as `<resources file>#<key>`. */
  readonly declaration: string;
  readonly kind: 'rollup' | 'column';
  /** The view table the declaration binds to, as `<frame>#<name>`. */
  readonly view_table: string;
} & ({ readonly answers: DemandAnswer } | { readonly skipped: readonly DemandSkip[] });

/**
 * The analysis of one recorded level: the refusal of a level whose demand
 * the record does not describe, or the placeholders of the level that the
 * analysis has no values for and the outcome of each candidate declaration
 * on the level's physical table.
 */
export type LevelDemandAnalysis =
  | { readonly table: string; readonly refused: PlanDemandRefusal }
  | {
      readonly table: string;
      /**
       * The view table the level compiled over, as `<frame>#<name>`: the
       * recorded `view_table`. `null` when the record names no view table or
       * the view has no table of that name over the level's physical table;
       * each declaration then compiles over its own view table.
       */
      readonly view_table: string | null;
      /**
       * The placeholders of the level's expressions that neither the window,
       * the bucket width nor the route binds, such as page filter values. The
       * compile decides without their values.
       */
      readonly unbound_placeholders: readonly string[];
      readonly declarations: readonly DeclarationDemandAnalysis[];
    };

/** The analysis of each input level, in input order. */
export interface PlanDemandAnalysis {
  readonly groups: readonly { readonly levels: readonly LevelDemandAnalysis[] }[];
}

/**
 * Compiles each recorded level against candidate declarations on its
 * physical table, installing one declaration at a time. The analysis uses
 * ready rollups that cover the group's window, or a materialized stored
 * column. The compiler clock uses the window end.
 *
 * A group without a window compiles each level under a context without a
 * time range, with the group's bucket interval when it has one. The compile
 * then adds no window predicate, and `_time_start` and `_time_end` take the
 * far-future default of `windowValues`, so a window guard is false for every
 * row. A stored column answers a level whose expressions read its
 * expression, which no time value changes. Each rollup is skipped without
 * a compile under the rollup refusal code `no_window`. Driver methods
 * `installedRollups` and `installedColumn` define the installed resource
 * shapes.
 *
 * A level whose recorded `view_table` names a table of the view over the
 * same physical table compiles over that table, as routing compiled it. The
 * declarations reachable from the table (`reachableBindings`) are compiled;
 * every other candidate is skipped as `not_reachable`. Without such a table,
 * a declaration compiles over its view table or the view table whose base
 * chain reaches it in the fewest steps, including imported tables.
 *
 * A level is a candidate only when its `where` clause contains every
 * conjunct of the predicate of the table it compiles over, including its
 * bases and route predicates, by definition key. The generated statement
 * omits those conjuncts because the compiler adds the full table-chain
 * predicate. Matching `_time_bucket` expressions are compiled as
 * `_time_bucket` when their unit divides the recorded bucket
 * width; the compiler binds the corresponding bucket count. The analysis
 * rewrites matching declared scalar and aggregate definitions to their names
 * before compiling the statement. It builds this mapping once per view table
 * during the analysis call (see {@link DeclaredNameFold}).
 *
 * The analysis creates and disposes a separate view instance for these
 * compiles, so installed-resource facts do not modify `input.instance`.
 *
 * @throws {PlanDemandWindowError} for a window whose end is not after its
 *   start, or a bucket width that is not a positive whole number.
 */
export function analyzePlanDemand(input: PlanDemandAnalysisInput): PlanDemandAnalysis {
  const { driver, instance } = input;
  using call = new ViewInstanceNode(instance.invocation, instance.route, instance.host);
  const routeValues = new ViewCompiler(driver, noDiscovery).parameters(call);
  // The declared names of each view table a level compiles over, keyed once for the call.
  const folds = new Map<string, DeclaredNameFold>();
  const groups = input.groups.map((group) => {
    const window = group.window === null ? null : windowRange(group.window);
    const bucketMs = group.bucketMs;
    if (bucketMs !== null && (!Number.isInteger(bucketMs) || bucketMs <= 0)) {
      throw new PlanDemandWindowError(
        `The bucket width ${bucketMs} is not a positive whole number of milliseconds.`,
      );
    }
    const analysis = new GroupAnalysis(input, call, window, bucketMs, routeValues, folds);
    return { levels: group.levels.map((level) => analysis.level(level)) };
  });
  return { groups };
}

/** A time range in epoch milliseconds. */
interface WindowRange {
  readonly start: number;
  readonly end: number;
}

function windowRange(window: DemandWindow): WindowRange {
  const start = 'start' in window ? window.start : window.end - window.lengthMs;
  if (!(window.end > start)) {
    throw new PlanDemandWindowError(
      `The window from ${start} to ${window.end} does not end after its start.`,
    );
  }
  return { start, end: window.end };
}

/** Discovery callback for a compiler with no installed resources. */
function noDiscovery(): undefined {
  return undefined;
}

/** Time units checked when matching a bucket width, from finest to coarsest. */
const BUCKET_UNITS: readonly TimeUnit[] = [
  'milliseconds',
  'seconds',
  'minutes',
  'hours',
  'days',
  'weeks',
];

/** Returns the output name for a generated select item. */
function itemName(index: number): string {
  return `demand_${index}`;
}

/**
 * The statement of a recorded level over one view table and the context it
 * compiles under, or why the level is not a candidate for the declarations of
 * that table.
 */
type LevelStatement =
  { readonly query: QueryNode; readonly context: DBQueryContext } | { readonly missing: string };

/**
 * The alias of the relation of `instance` whose view table is `viewTable`, as
 * `<frame>#<name>`, over physical table `table`, or `undefined` when the
 * instance has none.
 */
export function viewTableAlias(
  instance: ViewInstanceNode,
  viewTable: string,
  table: string,
): string | undefined {
  for (const [alias, relation] of instance.lowered.relations) {
    if (relation.table === table && viewTableRef(relation.viewRelation) === viewTable) {
      return alias;
    }
  }
  return undefined;
}

/** The declaration, kind and bound view table of the outcome of `resource`. */
function outcomeBase(
  resource: ResourceNode,
): Pick<DeclarationDemandAnalysis, 'declaration' | 'kind' | 'view_table'> {
  const kind = 'rollup' in resource.entry.resource ? 'rollup' : 'column';
  return { declaration: resource.ref, kind, view_table: resource.bound };
}

/**
 * The names an installed `resource` reads: the dimensions and measures of a
 * rollup, by name or under `as`. A stored column reads its expression, so it
 * prefers no name.
 */
function readNames(resource: ResourceNode): ReadonlySet<string> {
  const declared = resource.entry.resource;
  if (!('rollup' in declared)) {
    return NO_NAMES;
  }
  const names = new Set<string>();
  for (const field of [...declared.rollup.dimensions, ...declared.rollup.measures]) {
    if (typeof field === 'string') {
      names.add(field);
    } else {
      for (const name of Object.keys(field.as)) {
        names.add(name);
      }
    }
  }
  return names;
}

const NO_NAMES: ReadonlySet<string> = new Set();

/** A recorded expression and its definition key. */
interface ParsedText {
  readonly node: QueryExpressionNode;
  readonly key: string;
}

/** Analyzes levels that share a time range and bucket width. */
class GroupAnalysis {
  readonly #input: PlanDemandAnalysisInput;
  readonly #call: ViewInstanceNode;
  /** The group's time range; `null` for a group without a window. */
  readonly #window: WindowRange | null;
  readonly #bucketMs: number | null;
  readonly #dialect: QueryDialect;
  /** Placeholder values bound by the route and the recorded levels. */
  readonly #bound: ReadonlySet<string>;
  /** Caches installed rollups per declaration for the duration of this group. */
  readonly #rollups = new Map<ResourceNode, readonly InstalledRollup[]>();
  /** The declared names of each view table by alias, shared by the groups of one analysis call. */
  readonly #folds: Map<string, DeclaredNameFold>;

  constructor(
    input: PlanDemandAnalysisInput,
    call: ViewInstanceNode,
    window: WindowRange | null,
    bucketMs: number | null,
    routeValues: Readonly<Record<string, unknown>>,
    folds: Map<string, DeclaredNameFold>,
  ) {
    this.#input = input;
    this.#folds = folds;
    this.#call = call;
    this.#window = window;
    this.#bucketMs = bucketMs;
    this.#dialect = input.driver.queryDialect;
    const context = this.#context(
      bucketMs === null ? undefined : { value: bucketMs, unit: 'milliseconds' },
    );
    this.#bound = new Set([
      ...Object.keys(routeValues),
      ...Object.keys(levelValues(context, LevelFilters.none, false)),
    ]);
  }

  /** Analyzes one recorded level. */
  level(level: PlanDemandLevel): LevelDemandAnalysis {
    if ('refused' in level) {
      return { table: level.table, refused: level.refused };
    }
    const texts = {
      where: level.where.map((text) => this.#parse(text)),
      groupBy: level.group_by.map((text) => this.#parse(text)),
      aggregates: level.aggregates.map((text) => this.#parse(text)),
      rows: level.rows.map((text) => this.#parse(text)),
    };
    const levelAlias =
      level.view_table === undefined
        ? undefined
        : viewTableAlias(this.#call, level.view_table, level.table);
    const reachable =
      levelAlias === undefined
        ? undefined
        : new Set(reachableBindings(this.#call.lowered.relations.get(levelAlias)!.viewRelation));
    // The statement of each view table and choice of tied names, built on first use.
    const statements = new Map<string, LevelStatement>();
    const declarations = this.#candidates(level.table).map((resource) => {
      if (reachable !== undefined && !reachable.has(resource) && resource.enabled) {
        return this.#skip(
          resource,
          'not_reachable',
          `routing does not reach ${resource.ref}, bound to ${resource.bound}, from the level's table ${level.view_table}`,
        );
      }
      const alias = levelAlias ?? this.#aliasOf(resource);
      if (alias === undefined) {
        return this.#declaration(resource, level.table, undefined);
      }
      const fold = this.#foldOf(alias);
      const preferred = readNames(resource);
      const key = `${alias}\u0000${fold.choices(preferred)}`;
      let statement = statements.get(key);
      if (statement === undefined) {
        statement = this.#statement(texts, alias, fold, preferred);
        statements.set(key, statement);
      }
      return this.#declaration(resource, level.table, statement);
    });
    return {
      table: level.table,
      view_table: levelAlias === undefined ? null : level.view_table!,
      unbound_placeholders: this.#unbound([
        ...texts.where,
        ...texts.groupBy,
        ...texts.aggregates,
        ...texts.rows,
      ]),
      declarations,
    };
  }

  #parse(text: string): ParsedText {
    const node = this.#dialect.parseExpressionOrThrow(q.uncached, text);
    return { node, key: definitionKey(node, this.#dialect) };
  }

  /** Returns sorted placeholder names from `texts` that have no bound value. */
  #unbound(texts: readonly ParsedText[]): readonly string[] {
    const names = new Set<string>();
    for (const { node } of texts) {
      for (const { name } of node.freePlaceholders(this.#dialect)) {
        if (!this.#bound.has(name)) {
          names.add(name);
        }
      }
    }
    return [...names].sort();
  }

  /**
   * Returns reachable `rollup` and `column` declarations for physical table
   * `table`, including enabled and disabled declarations, once each in view
   * table order, restricted to {@link PlanDemandAnalysisInput.declarations}.
   */
  #candidates(table: string): ResourceNode[] {
    const candidates: ResourceNode[] = [];
    const seen = new Set<ResourceNode>();
    const only = this.#input.declarations;
    for (const relation of this.#call.lowered.relations.values()) {
      if (relation.table !== table) {
        continue;
      }
      for (const resource of reachableBindings(relation.viewRelation)) {
        const declared = resource.entry.resource;
        if (
          seen.has(resource) ||
          resource.physical !== table ||
          (only !== null && !only.has(resource.ref)) ||
          !('rollup' in declared || 'column' in declared)
        ) {
          continue;
        }
        seen.add(resource);
        candidates.push(resource);
      }
    }
    return candidates;
  }

  /**
   * Returns the alias for the bound table or the alias whose base chain
   * reaches it in the fewest steps. Ties use view order. Returns `undefined`
   * when no view table contains the declaration.
   */
  #aliasOf(resource: ResourceNode): string | undefined {
    let nearest: string | undefined;
    let nearestSteps = Infinity;
    for (const [alias, relation] of this.#call.lowered.relations) {
      let steps = 0;
      for (
        let table: ViewRelationNode | undefined = relation.viewRelation;
        table !== undefined && steps < nearestSteps;
        table = table.base, steps++
      ) {
        if (table === resource.viewRelation) {
          if (steps === 0) {
            return alias;
          }
          nearest = alias;
          nearestSteps = steps;
          break;
        }
      }
    }
    return nearest;
  }

  /** The declared names of the view table of `alias`, keyed on first use in the analysis call. */
  #foldOf(alias: string): DeclaredNameFold {
    let fold = this.#folds.get(alias);
    if (fold === undefined) {
      const relation = this.#call.lowered.relations.get(alias)!;
      const scope = declaredDefinitionScope(relation);
      fold = DeclaredNameFold.of(
        scope.keys(),
        this.#expander(relation, alias, scope),
        this.#dialect,
      );
      this.#folds.set(alias, fold);
    }
    return fold;
  }

  /** Builds a level context with the group's time range and optional bucket interval. */
  #context(interval: TimeInterval | undefined): DBQueryContext {
    const window = this.#window;
    const timerange =
      window === null ? {} : { timerange: { start: window.start, end: window.end } };
    return interval === undefined
      ? timerange
      : { ...timerange, resolution: { interval }, interval };
  }

  /**
   * Builds the level statement over `alias`, omitting predicate conjuncts
   * that the compiler adds, or returns the first conjunct the level does not
   * satisfy. The candidate check compares recorded conjuncts with the view
   * table predicate, both expanded over physical columns. It runs before the
   * statement expressions are rewritten to declared names by `fold`, which
   * writes the names of `preferred` among names that share a definition.
   */
  #statement(
    texts: {
      readonly where: readonly ParsedText[];
      readonly groupBy: readonly ParsedText[];
      readonly aggregates: readonly ParsedText[];
      readonly rows: readonly ParsedText[];
    },
    alias: string,
    fold: DeclaredNameFold,
    preferred: ReadonlySet<string>,
  ): LevelStatement {
    const dialect = this.#dialect;
    const relation = this.#call.lowered.relations.get(alias)!;
    const ref = viewTableRef(relation.viewRelation);
    const render = (node: QueryNode): string => dialect.render(node).sql;
    const expander = this.#expander(relation, alias, declaredDefinitionScope(relation));
    const held = new Set(texts.where.map(({ key }) => key));
    const own = new Set<string>();
    const predicate = relation.scopedWhere;
    const conjuncts =
      predicate === undefined
        ? []
        : conjunctsOf(QueryNodeBase.parseThrough(predicate, dialect.context));
    for (const conjunct of conjuncts) {
      const expanded = expander.expand(conjunct);
      if ('refused' in expanded) {
        return {
          missing: `the conjunct ${render(conjunct)} of ${ref} does not expand over physical columns: ${expanded.refused}`,
        };
      }
      const key = definitionKey(expanded.expression, dialect);
      if (!held.has(key)) {
        return {
          missing: `the level does not hold the conjunct ${render(expanded.expression)} of ${ref}`,
        };
      }
      own.add(key);
    }
    const bucket = this.#bucket(relation, alias, [...texts.groupBy, ...texts.rows]);
    const build = q.uncached;
    const element = ({ node, key }: ParsedText): QueryExpressionNode =>
      bucket.key !== undefined && key === bucket.key
        ? build.ident(TIME_BUCKET)
        : fold.fold(node, preferred);
    const groupBy = texts.groupBy.map(element);
    const grouped = groupBy.length > 0 || texts.aggregates.length > 0;
    const items = grouped
      ? [...groupBy, ...texts.aggregates.map(({ node }) => fold.fold(node, preferred))]
      : texts.rows.map(element);
    const selected = items.length === 0 ? [build.number(1)] : items;
    const where = texts.where
      .filter(({ key }) => !own.has(key))
      .map(({ node }) => fold.fold(node, preferred));
    const query = build.select({
      items: selected.map((node, index) => build.selectItemAs(itemName(index), node)),
      from: build.ident(alias),
      ...(where.length > 0
        ? { where: where.reduce((left, right) => build.binary(left, { and: {} }, right)) }
        : {}),
      ...(groupBy.length > 0 ? { group_by: groupBy } : {}),
    });
    return { query, context: this.#context(bucket.interval) };
  }

  /**
   * Finds the group's bucket interval and the matching `_time_bucket` key in
   * `elements`. If no expression matches, returns the coarsest interval that
   * divides the width without a key. Returns no interval when the group has
   * no bucket width.
   */
  #bucket(
    relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    alias: string,
    elements: readonly ParsedText[],
  ): { interval: TimeInterval | undefined; key: string | undefined } {
    const bucketMs = this.#bucketMs;
    if (bucketMs === null) {
      return { interval: undefined, key: undefined };
    }
    const keys = new Set(elements.map(({ key }) => key));
    const specs = relation.specs(this.#dialect, tableSpecs);
    let coarsest: TimeInterval | undefined;
    for (const unit of BUCKET_UNITS) {
      const unitMs = intervalToMs({ value: 1, unit });
      if (bucketMs % unitMs !== 0) {
        continue;
      }
      const interval = { value: bucketMs / unitMs, unit };
      coarsest = interval;
      if (keys.size === 0) {
        continue;
      }
      const timed = specs.timed(intervalNodeUnit(unit));
      const scope = declaredDefinitionScope(relation);
      for (const name of [TIMESTAMP, TIME_BUCKET]) {
        const scalar = timed.scalars.get(name);
        if (scalar !== undefined) {
          scope.set(name, { body: scalar.body, column: true });
        }
      }
      const expanded = this.#expander(relation, alias, scope).expand(q.uncached.ident(TIME_BUCKET));
      if ('refused' in expanded) {
        continue;
      }
      const key = definitionKey(expanded.expression, this.#dialect);
      if (keys.has(key)) {
        return { interval, key };
      }
    }
    return { interval: coarsest, key: undefined };
  }

  /** Creates an expander for `alias` that preserves placeholders. */
  #expander(
    relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    alias: string,
    scope: DefinitionScope,
  ): DefinitionExpander {
    return new DefinitionExpander(scope, this.#dialect, {
      parameters: 'keep',
      build: relation.cached.layer.uncached,
      table: alias,
      subqueries: 'keep',
    });
  }

  /** The outcome of `resource` skipped for `code`. */
  #skip(resource: ResourceNode, code: DemandSkipCode, reason: string): DeclarationDemandAnalysis {
    return { ...outcomeBase(resource), skipped: [{ variant: null, code, reason }] };
  }

  /**
   * Analyzes `resource` against a level of physical table `table`, compiled
   * as `statement`; `undefined` when the view has no table to compile it
   * over.
   */
  #declaration(
    resource: ResourceNode,
    table: string,
    statement: LevelStatement | undefined,
  ): DeclarationDemandAnalysis {
    const base = outcomeBase(resource);
    const { kind } = base;
    if (!resource.enabled) {
      return this.#skip(
        resource,
        'disabled',
        `${resource.ref} is disabled, and a compile reads only enabled declarations`,
      );
    }
    if (statement === undefined) {
      return this.#skip(resource, 'no_view_table', `the view has no table ${resource.bound}`);
    }
    if ('missing' in statement) {
      return this.#skip(resource, 'not_candidate', statement.missing);
    }
    try {
      if (kind === 'column') {
        return this.#column(resource, table, statement, base);
      }
      const window = this.#window;
      if (window === null) {
        return this.#skip(
          resource,
          'no_window',
          `the executions have no window, and ${resource.ref} answers only the buckets that cover one`,
        );
      }
      return this.#rollup(resource, table, statement, base, window);
    } catch (error) {
      // A recorded level can name an output of another level of its statement,
      // or a column that the declaration of the table no longer lists.
      if (UndeclaredColumnError.is(error)) {
        const names = error.columns.map((column) => `"${column}"`).join(', ');
        return this.#skip(
          resource,
          'not_candidate',
          `the level reads ${names}, which the \`table\` declaration of "${error.table}" does not list`,
        );
      }
      throw error;
    }
  }

  /** Returns the installed rollup shapes for `resource` over `window`, the group's window. */
  #installedRollups(resource: ResourceNode, window: WindowRange): readonly InstalledRollup[] {
    let rollups = this.#rollups.get(resource);
    if (rollups === undefined) {
      const { driver } = this.#input;
      rollups = driver.resources.installedRollups(resource, driver.deployment, {
        fromMs: window.start,
        toMs: window.end,
      });
      this.#rollups.set(resource, rollups);
    }
    return rollups;
  }

  #rollup(
    resource: ResourceNode,
    table: string,
    statement: { readonly query: QueryNode; readonly context: DBQueryContext },
    base: Pick<DeclarationDemandAnalysis, 'declaration' | 'kind' | 'view_table'>,
    window: WindowRange,
  ): DeclarationDemandAnalysis {
    const { driver } = this.#input;
    const rollups = this.#installedRollups(resource, window);
    if (rollups.length === 0) {
      const offer = rollupOffer(resource, (declaration) =>
        driver.resources.rollupOffer(declaration, driver.deployment),
      );
      const skipped = (offer?.planned.variants ?? []).flatMap((variant): DemandSkip[] =>
        'refused' in variant
          ? [{ variant: variant.key, code: 'not_installable', reason: variant.refused.join('; ') }]
          : [],
      );
      return {
        ...base,
        skipped:
          skipped.length > 0
            ? skipped
            : [
                {
                  variant: null,
                  code: 'not_installable',
                  reason: `installation creates no rollup for ${resource.ref}`,
                },
              ],
      };
    }
    const uses = this.#compile(table, { ...NO_INSTALLED_RESOURCES, rollups }, statement);
    const prefix = `${resource.ref}/`;
    for (const use of uses) {
      if ('rollup' in use && use.rollup.owner.declaration.startsWith(prefix)) {
        const { owner, grainMs, edges } = use.rollup;
        return {
          ...base,
          answers: {
            rollup: { variant: owner.declaration.slice(prefix.length), grain_ms: grainMs, edges },
          },
        };
      }
    }
    const variants = new Map(
      rollups.map((rollup) => [rollup.name, rollup.owner.declaration.slice(prefix.length)]),
    );
    const skipped = uses.flatMap((use): DemandSkip[] => {
      if (!('skipped_rollup' in use)) {
        return [];
      }
      const variant = variants.get(use.skipped_rollup.name);
      return variant === undefined
        ? []
        : [{ variant, code: use.skipped_rollup.code, reason: use.skipped_rollup.reason }];
    });
    return {
      ...base,
      skipped:
        skipped.length > 0
          ? skipped
          : [
              {
                variant: null,
                code: 'not_read',
                reason: `the compile reported no read or refusal of ${resource.ref}`,
              },
            ],
    };
  }

  #column(
    resource: ResourceNode,
    table: string,
    statement: { readonly query: QueryNode; readonly context: DBQueryContext },
    base: Pick<DeclarationDemandAnalysis, 'declaration' | 'kind' | 'view_table'>,
  ): DeclarationDemandAnalysis {
    const { driver } = this.#input;
    const key = resource.columnKey(driver.resources.columnKey);
    if (key === null) {
      return {
        ...base,
        skipped: [
          {
            variant: null,
            code: 'not_installable',
            reason: `${resource.ref} stores no expression`,
          },
        ],
      };
    }
    const column = driver.resources.installedColumn(resource);
    if (column === null) {
      return {
        ...base,
        skipped: [
          {
            variant: null,
            code: 'not_installable',
            reason: `installation creates no column for ${resource.ref}`,
          },
        ],
      };
    }
    const uses = this.#compile(
      table,
      { ...NO_INSTALLED_RESOURCES, columns: new Map([[key, column]]) },
      statement,
    );
    for (const use of uses) {
      if ('stored_column' in use && use.stored_column.owner?.declaration === resource.ref) {
        return { ...base, answers: { stored_column: { column: use.stored_column.column } } };
      }
    }
    return {
      ...base,
      skipped: [
        {
          variant: null,
          code: 'not_read',
          reason: `the level reads no expression that the column of ${resource.ref} stores`,
        },
      ],
    };
  }

  /**
   * Compiles `statement` against the call's view with `installed` reported
   * for `table` and the group's end time as the compiler clock; the
   * compiler's own clock for a group without a window.
   */
  #compile(
    table: string,
    installed: InstalledResources,
    statement: { readonly query: QueryNode; readonly context: DBQueryContext },
  ): readonly ResourceUse[] {
    const node = new InstalledResourcesNode(installed);
    const window = this.#window;
    const discover = (read: string) => (read === table ? node : undefined);
    const compiler =
      window === null
        ? new ViewCompiler(this.#input.driver, discover)
        : new ViewCompiler(this.#input.driver, discover, { now: () => window.end });
    return compiler.compile(this.#call, statement.query, statement.context).resources.uses;
  }
}
