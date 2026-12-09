import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import type { ViewAggregateSpec, ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import {
  ViewMeasureScalarNode,
  type ViewExpressionScalarNode,
  type ViewScalarNode,
} from '../../view/model/view_scalar_node.ts';
import type { ViewRelationNode } from '../../view/model/view_relation_node.ts';
import { reachableBindings } from './relation_resources.ts';
import type { ResourceNode } from './resource_node.ts';

/**
 * Where a name of a rollup offer comes from: a scalar or physical column of
 * the source view table that the declaration lists (`declared`), a scalar
 * the declaration defines under `as`, an aggregate scalar that a listed
 * measure reads and the rollup stores as well (`stored`), or an aggregate
 * scalar of the source table that no measure lists and that reads only
 * readable measures (`served`).
 */
export type RollupOfferOrigin = 'declared' | 'as' | 'stored' | 'served';

/** A name that a rollup stores or serves, and the source scalar behind it. */
export interface RollupOfferName {
  readonly name: string;
  /**
   * The scalar of the source view table (`ResourceNode.viewRelation.scalars`)
   * that defines the name, or the scalar the declaration defines under `as`;
   * `null` for a physical column of the source table.
   */
  readonly scalar: ViewScalarNode | null;
  readonly origin: RollupOfferOrigin;
}

/** A dimension of a rollup: a target column of the dimension's name. */
export interface RollupOfferDimension extends RollupOfferName {
  readonly origin: 'declared' | 'as';
  /**
   * Whether the dimension's value is constant within each series of the
   * source table: it reads only the columns of the table's series identity
   * and descriptive fields.
   */
  readonly series: boolean;
  /**
   * Whether the dimension's value is constant within each epoch of a series:
   * it reads only the columns of the series identity, the descriptive fields
   * and the accumulation start.
   */
  readonly epoch: boolean;
}

/**
 * A row scalar of the source table that the declaration does not list and
 * whose definition reads only listed dimensions, directly or through other
 * such scalars. Each stored row holds one value of every dimension it reads,
 * so the scalar has one value per stored row, and the target can define it
 * with the source table's body.
 */
export interface RollupDerivedName {
  readonly name: string;
  /** The listed dimensions the definition reads, directly or through other derived scalars. */
  readonly reads: readonly string[];
  /** The other derived scalars the definition reads directly. */
  readonly through: readonly string[];
}

/** A derived scalar the target defines, with what keeps its value within a series. */
export interface RollupOfferDerived extends RollupDerivedName {
  /** The source table's body, bound to the host route, which reads dimensions and derived scalars. */
  readonly body: QueryExpressionNode;
  /** Whether every dimension of {@link reads} is constant within each series. */
  readonly series: boolean;
  /** Whether every dimension of {@link reads} is constant within each epoch of a series. */
  readonly epoch: boolean;
}

/** A derived scalar the target defines, or why it cannot. */
export type RollupOfferDerivation = RollupOfferDerived | { name: string; refused: string };

/** What a level must satisfy, beside the names it reads, to read a measure from the rollup. */
export interface RollupReadRequirement {
  /** Whether the read reads the bounds of the level's window, which a level without a time range has no value for. */
  readonly window: boolean;
  /**
   * The dimensions a level may group by and add filters on, beside the time
   * bucket: those whose {@link RollupOfferDimension.series} or
   * {@link RollupOfferDimension.epoch} flag is set. `null` when the read
   * holds under any grouping. A level that groups by position cannot read a
   * measure with a requirement.
   */
  readonly within: 'series' | 'epoch' | null;
  /**
   * Target columns that must not hold `NULL` in the installed rollup
   * (`InstalledRollup.nullableColumns`): the first and last sample states of
   * a cumulative counter with nullable values cannot keep the breaks a `NULL`
   * leaves in its sample chain.
   */
  readonly nonNullable: readonly string[];
}

/** How a level reads a measure back from the rollup's target. */
export interface RollupMeasureRead {
  /**
   * The target columns the read reads: those that hold the states of the
   * measure and of the measures it depends on, and the dimensions its read
   * scalars read, such as the identity of a series.
   */
  readonly columns: readonly string[];
  /**
   * The scalars of {@link RollupOfferPlan.relation} the read reads: the measure's
   * own scalar, its helpers, and those of the measures it depends on.
   */
  readonly scalars: readonly string[];
  readonly requires: RollupReadRequirement;
}

/**
 * A state that an aggregate call a level writes itself needs: the column its
 * plan names the state by, and the key a rollup's stored states are compared
 * by ({@link RollupOfferPlan.storedState}).
 */
export interface RollupInlineState {
  readonly column: string;
  readonly key: string;
}

/** An expression over the target's columns that reads an aggregate call back from stored states. */
export interface RollupInlineReader {
  /**
   * The aggregate over the target's columns that reads the call back, where
   * `renames` maps each planned column of the reader's states to the stored
   * column that holds its state.
   */
  read(renames: ReadonlyMap<string, string>): QueryExpressionNode;
}

/**
 * How a level reads an aggregate call that it writes itself, such as
 * `countIf(IsError)`, from a rollup's stored states, planned as an unnamed
 * aggregate of the level's view table.
 */
export interface RollupInlinePlan extends RollupInlineReader {
  /** The states the call reads, one per planned column. */
  readonly states: readonly RollupInlineState[];
  readonly requires: RollupReadRequirement;
  /**
   * The read of a call with a condition, such as `countIf(Status = 'failed')`,
   * from the states of the call without its condition, filtered by the
   * condition over the stored rows, or why the condition cannot filter them;
   * `null` for a call without a condition.
   */
  readonly unfiltered: RollupUnfilteredRead | { readonly refused: string } | null;
}

/**
 * The read of a conditional aggregate call from the states of the same call
 * without its condition: each merge of the read reads only the stored rows
 * that hold the condition.
 */
export interface RollupUnfilteredRead extends RollupInlineReader {
  /** The states of the call without its condition, one per planned column. */
  readonly states: readonly RollupInlineState[];
  /** The names the condition reads, which each stored row must hold one value of. */
  readonly names: ReadonlySet<string>;
  /** The condition's SQL text. */
  readonly condition: string;
}

/** The plan of an inline aggregate call, or why no rollup can store its states. */
export type RollupInlinePlanResult = { plan: RollupInlinePlan } | { refused: string };

/**
 * Plans the aggregate calls that one level writes itself over the level's
 * view table, and keys the row expressions it writes. A compile builds one
 * planner for each level it matches with rollups
 * (`DBResourceDriver.rollupInlinePlanner`), and nothing keeps the planner,
 * its plans or its keys after the compile.
 */
export interface RollupInlinePlanner {
  /** The plan of `call`, an aggregate call read in the level's environment. */
  plan(call: NodeRead<QueryExpressionNode>): RollupInlinePlanResult;
  /**
   * The definition key of `expression`, a row expression read in the level's
   * environment, over the physical columns of the level's view table, as
   * {@link RollupOfferDefinitions} keys the declared side; `undefined` for an
   * expression that does not expand, or that holds a placeholder, a
   * subquery, a window or a non-deterministic call.
   */
  definitionKey(expression: NodeRead<QueryExpressionNode>): string | undefined;
}

/** A measure the rollup stores or serves, with its read or the reason the target cannot read it back. */
export type RollupOfferMeasure = RollupOfferName &
  ({ readonly read: RollupMeasureRead } | { readonly refused: string });

/** A conjunct of a predicate over the source table's names, with the names it reads outside its subqueries. */
export interface RollupOfferConjunct {
  readonly node: QueryExpressionNode;
  readonly names: ReadonlySet<string>;
}

/**
 * A target column that stores whether a row matches a condition of a
 * measure's filter, which a level that reads only some measures needs to
 * leave out the groups no row of those measures falls into.
 */
export interface RollupOfferFilter {
  readonly column: string;
  readonly condition: RollupOfferConjunct;
}

/**
 * A condition of a measure's filter that the declared dimensions compute, so
 * the rollup stores no filter column for it: `expression` computes the
 * condition from the dimension columns it reads (`names`).
 */
export interface RollupOfferComputedCondition {
  readonly condition: RollupOfferConjunct;
  readonly expression: QueryExpressionNode;
  readonly names: ReadonlySet<string>;
}

/** How the target stores a condition of a measure's filter: a filter column, or the dimensions that compute it. */
export type RollupStoredCondition =
  { readonly column: string } | { readonly computed: RollupOfferComputedCondition };

/** The parts of a variant that its declaration decides. */
interface RollupOfferVariantBase {
  /** The declared name, `<path>#<key>/<variant>`, which is `ResourceOwner.declaration` of its installed rollup. */
  readonly name: string;
  /** The variant key, such as `1m`. */
  readonly key: string;
  /** The declared name of the finer variant this variant reads, when it cascades. */
  readonly finer: string | undefined;
}

/** A variant of the rollup as installation would install it, or why installation refuses it. */
export type RollupOfferVariant = RollupOfferVariantBase &
  (
    | {
        readonly grain: TimeInterval;
        readonly grainMs: number;
        /** The content hash installation records (`InstalledRollup.hash`). */
        readonly hash: string;
        /** The target table installation creates, qualified with the deployment database. */
        readonly target: string;
      }
    | { readonly refused: readonly string[] }
  );

/**
 * The definition keys of the declared side of a rollup, over the physical
 * columns of its bound source table, which a level's expressions are compared
 * by when their names do not answer the level (see {@link RollupInlinePlanner.definitionKey}).
 */
export interface RollupOfferDefinitions {
  /**
   * The name of each dimension that stores an expression, by the definition
   * key of the expression: a dimension defined under `as`, and a dimension
   * listed by the name of an expression scalar of the source table. The first
   * dimension of a key holds it.
   */
  readonly dimensions: ReadonlyMap<string, string>;
  /**
   * The definition key of each conjunct that every stored row holds, by the
   * conjunct's structural key: the conjuncts of the bound source table's
   * predicate and of the declaration's `where`. A conjunct that does not
   * expand has no entry.
   */
  readonly where: ReadonlyMap<string, string>;
}

/** The target columns a level reads for a demand, or the first demanded name the rollup cannot answer. */
export type RollupTargetColumns = { columns: readonly string[] } | { refused: string };

/** A name the declaration lists, as a dimension or a measure, and the source scalar behind it. */
export interface RollupDeclaredName extends RollupOfferName {
  readonly origin: 'declared' | 'as';
}

/**
 * Builds the planned part of an offer (see {@link RollupOffer.planned}). A
 * driver gives each offer its own planner, which holds what planning reads
 * beside the offer's names, and disposing the offer disposes the planner.
 */
export interface RollupOfferPlanner extends InternedHolder, Disposable {
  plan(offer: RollupOffer): RollupOfferPlan;
}

/** What a database driver derives from a rollup declaration without planning it; see {@link RollupOffer}. */
export interface RollupOfferBody {
  /** The declaration as `<path>#<key>` (`ResourceNode.ref`). */
  readonly ref: string;
  /** The declared dimensions, in declaration order. */
  readonly dimensions: ReadonlyMap<string, RollupDeclaredName>;
  /** The declared measures, in declaration order. */
  readonly measures: ReadonlyMap<string, RollupDeclaredName>;
  /** The conjuncts of the declaration's `where`, over the source table's names. */
  readonly where: readonly RollupOfferConjunct[];
  /** The view table the declaration names (`ResourceNode.viewRelation`). */
  readonly source: ViewRelationNode;
  readonly planner: RollupOfferPlanner;
}

/**
 * The declared side of a rollup declaration, in two parts. The names part
 * holds the dimension and measure names the declaration lists with the
 * source scalars behind them, and the conjuncts of its stored `where`, which
 * a driver derives without planning any measure. The planned part
 * ({@link planned}) holds how a level reads the target, the target columns,
 * the filter dimensions and the variants with their hashes, and is built on
 * its first read. A driver builds the offer once per declaration
 * (`DBResourceDriver.rollupOffer`), and {@link rollupOffer} keeps it on the
 * declaration's `ResourceNode`. The offer holds no window, no clock and no
 * installed state, and exists for disabled declarations and for those no
 * database installed.
 *
 * Disposing the offer disposes the planned part and the planner.
 */
export class RollupOffer implements InternedHolder, Disposable {
  readonly ref: string;
  readonly dimensions: ReadonlyMap<string, RollupDeclaredName>;
  readonly measures: ReadonlyMap<string, RollupDeclaredName>;
  readonly where: readonly RollupOfferConjunct[];
  readonly #source: ViewRelationNode;
  readonly #planner: RollupOfferPlanner;
  /** See {@link planned}. */
  #planned: RollupOfferPlan | undefined;
  /** See {@link derived}. */
  #derived: ReadonlyMap<string, RollupDerivedName> | undefined;

  constructor(body: RollupOfferBody) {
    this.ref = body.ref;
    this.dimensions = body.dimensions;
    this.measures = body.measures;
    this.where = body.where;
    this.#source = body.source;
    this.#planner = body.planner;
  }

  /** Passes the scalars of the names, the conjuncts, the planner and the planned part to `mark`. */
  markInterned(mark: InternedMark): void {
    for (const dimension of this.dimensions.values()) {
      mark.value(dimension.scalar);
    }
    for (const measure of this.measures.values()) {
      mark.value(measure.scalar);
    }
    mark.value(this.where);
    mark.holder(this.#planner);
    mark.value(this.#planned);
  }

  /** Disposes the planned part and the planner. */
  [Symbol.dispose](): void {
    const planned = this.#planned;
    this.#planned = undefined;
    planned?.[Symbol.dispose]();
    this.#planner[Symbol.dispose]();
  }

  /**
   * Whether the offer could serve the aggregate `name` without planning any
   * measure: `name` is a declared measure, or an aggregate scalar of the
   * source table whose references, as the table's classification holds them,
   * are all names the offer could serve, a measure of the source table, whose
   * states planning compares, or an aggregate scalar that no measure lowers,
   * such as `Failures: countIf(IsError)`, whose calls' states planning
   * compares. A name a declared measure reads as an
   * aggregate is one the offer could serve. The answer errs towards `true`: an
   * aggregate that calls an aggregate function over served names answers
   * `true`, and {@link planned} decides.
   */
  serves(name: string): boolean {
    // A measure that no field names can read the states the rollup stores for the declared ones.
    if (
      this.measures.has(name) ||
      this.#source.scalars.get(name) instanceof ViewMeasureScalarNode
    ) {
      return true;
    }
    const { aggregates } = this.#source.preparation().result;
    if (this.#stores(name, aggregates)) {
      return true;
    }
    // An aggregate scalar that no measure lowers can read the states of its aggregate calls.
    if (aggregates.get(name)?.measured === false) {
      return true;
    }
    return this.#combines(name, aggregates, new Set());
  }

  /**
   * Whether `name` is a declared measure, or an aggregate that a declared
   * measure reads through its references, which the rollup stores as well.
   */
  #stores(name: string, aggregates: ReadonlyMap<string, ViewAggregateSpec>): boolean {
    if (this.measures.has(name)) {
      return true;
    }
    if (!aggregates.has(name)) {
      return false;
    }
    const pending = [...this.measures.keys()];
    const seen = new Set(pending);
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const reference of aggregates.get(next)?.references ?? []) {
        if (reference === name) {
          return true;
        }
        if (!seen.has(reference) && aggregates.has(reference)) {
          seen.add(reference);
          pending.push(reference);
        }
      }
    }
    return false;
  }

  /** Whether `name` is an aggregate whose references are all names the offer could serve. */
  #combines(
    name: string,
    aggregates: ReadonlyMap<string, ViewAggregateSpec>,
    visiting: Set<string>,
  ): boolean {
    if (visiting.has(name)) {
      return false;
    }
    visiting.add(name);
    const references = aggregates.get(name)?.references;
    if (references === undefined || references.size === 0) {
      return false;
    }
    for (const reference of references) {
      if (
        !this.#stores(reference, aggregates) &&
        !this.#combines(reference, aggregates, visiting)
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * The planned part of the offer, which the planner builds on the first
   * read. This is a kept value of one entry without a key: it depends on the
   * declaration alone, the offer owns it, and disposing the offer disposes it.
   */
  get planned(): RollupOfferPlan {
    return (this.#planned ??= this.#planner.plan(this));
  }

  /**
   * The row scalars of the source table that the target can define from the
   * dimensions the declaration lists ({@link RollupDerivedName}), by name.
   * A scalar qualifies when it is no listed dimension, evaluates no window,
   * its references can be read, and each reference is a dimension listed by
   * its source name (`declared`) or another qualifying scalar. A dimension
   * defined under `as` stores another value than the source name it holds,
   * so a source body never reads it. The planned part
   * ({@link RollupOfferPlan.derived}) decides whether the target can
   * evaluate each one.
   *
   * This is a value of one entry without a key: it depends on the
   * declaration alone, the offer computes it on the first read and owns it.
   */
  get derived(): ReadonlyMap<string, RollupDerivedName> {
    return (this.#derived ??= this.#derive());
  }

  #derive(): ReadonlyMap<string, RollupDerivedName> {
    const { scalars } = this.#source.preparation().result;
    const derived = new Map<string, RollupDerivedName>();
    const refused = new Set<string>();
    const visit = (name: string): RollupDerivedName | undefined => {
      const known = derived.get(name);
      if (known !== undefined || refused.has(name)) {
        return known;
      }
      // A cycle refuses the scalar that closes it.
      refused.add(name);
      const spec = scalars.get(name);
      if (
        spec === undefined ||
        spec.internal ||
        spec.window ||
        spec.references === undefined ||
        this.dimensions.has(name)
      ) {
        return undefined;
      }
      const reads = new Set<string>();
      const through: string[] = [];
      for (const reference of spec.references) {
        if (this.dimensions.get(reference)?.origin === 'declared') {
          reads.add(reference);
          continue;
        }
        const other = reference === name ? undefined : visit(reference);
        if (other === undefined) {
          return undefined;
        }
        through.push(reference);
        other.reads.forEach((read) => reads.add(read));
      }
      const result: RollupDerivedName = {
        name,
        reads: [...this.dimensions.keys()].filter((dimension) => reads.has(dimension)),
        through,
      };
      refused.delete(name);
      derived.set(name, result);
      return result;
    };
    for (const name of scalars.keys()) {
      visit(name);
    }
    return derived;
  }
}

/** What a driver derives from a rollup declaration by planning it; see {@link RollupOfferPlan}. */
export interface RollupOfferPlanBody {
  /** The declared dimensions in declaration order, with what keeps their values within a series. */
  readonly dimensions: ReadonlyMap<string, RollupOfferDimension>;
  /** The scalars of {@link RollupOffer.derived}, each with its body or why the target cannot define it. */
  readonly derived: ReadonlyMap<string, RollupOfferDerivation>;
  /** The declared measures in declaration order, then the measures they depend on, then the served aggregates. */
  readonly measures: ReadonlyMap<string, RollupOfferMeasure>;
  readonly filters: readonly RollupOfferFilter[];
  /** The conditions of the measures' filters that the dimensions compute. */
  readonly computed: readonly RollupOfferComputedCondition[];
  /**
   * The conjuncts of the filter of the measures, over the source table's
   * names: the rollup keeps only the rows in the scope of one of its stored
   * measures when each stored measure reads a scope. Empty when it keeps
   * every row of the table and of its `where`.
   */
  readonly keptRows: readonly RollupOfferConjunct[];
  /**
   * The stored column of each state the rollup stores, by its merge encoding
   * and the definition key of its insert over the source table's physical
   * columns, as an inline plan keys its states ({@link RollupInlineState.key}).
   */
  readonly states: ReadonlyMap<string, string>;
  readonly definitions: RollupOfferDefinitions;
  /** The target column that holds each row's bucket start. */
  readonly bucket: string;
  /** The variants, finest first. */
  readonly variants: readonly RollupOfferVariant[];
  /**
   * The target as a view table: the dimensions and the bucket as columns,
   * each readable measure as a scalar of its name that reads the stored
   * states, each derived scalar with its body over the dimension columns,
   * and the bucket column as the timestamp. Its physical table is
   * the target of the first variant installation accepts (see
   * {@link rollupVariantIdentifiers}). `undefined` when installation refuses
   * every variant.
   */
  readonly relation: ParameterizedViewRelationNode<ViewExpressionScalarNode> | undefined;
}

/**
 * The planned part of a {@link RollupOffer}: the reads of its measures with
 * their requirements, the served and stored aggregates, the filter
 * dimensions, the definition keys of the stored dimensions and conjuncts,
 * the variants and the view table over the target.
 *
 * Disposing the part disposes {@link relation}.
 */
export class RollupOfferPlan implements InternedHolder, Disposable {
  readonly ref: string;
  readonly dimensions: ReadonlyMap<string, RollupOfferDimension>;
  readonly derived: ReadonlyMap<string, RollupOfferDerivation>;
  readonly measures: ReadonlyMap<string, RollupOfferMeasure>;
  readonly filters: readonly RollupOfferFilter[];
  readonly computed: readonly RollupOfferComputedCondition[];
  readonly keptRows: readonly RollupOfferConjunct[];
  readonly bucket: string;
  readonly variants: readonly RollupOfferVariant[];
  readonly relation: ParameterizedViewRelationNode<ViewExpressionScalarNode> | undefined;
  readonly #states: ReadonlyMap<string, string>;
  /** The filter and computed conditions by the structural key of the condition; see {@link storedCondition}. */
  readonly #conditions: ReadonlyMap<string, RollupStoredCondition>;
  readonly #definitions: RollupOfferDefinitions;
  /** The values of {@link RollupOfferDefinitions.where}; see {@link storesWhere}. */
  readonly #whereDefinitions: ReadonlySet<string>;

  constructor(ref: string, body: RollupOfferPlanBody) {
    this.ref = ref;
    this.dimensions = body.dimensions;
    this.derived = body.derived;
    this.measures = body.measures;
    this.filters = body.filters;
    this.computed = body.computed;
    this.keptRows = body.keptRows;
    this.bucket = body.bucket;
    this.variants = body.variants;
    this.relation = body.relation;
    this.#states = body.states;
    const conditions = new Map<string, RollupStoredCondition>();
    for (const filter of body.filters) {
      conditions.set(NodeRead.of(filter.condition.node).structuralKey, { column: filter.column });
    }
    for (const computed of body.computed) {
      conditions.set(NodeRead.of(computed.condition.node).structuralKey, { computed });
    }
    this.#conditions = conditions;
    this.#definitions = body.definitions;
    this.#whereDefinitions = new Set(body.definitions.where.values());
  }

  /**
   * Whether the declared side has a definition key a level's expression can
   * match: a dimension that stores an expression, or a stored conjunct.
   */
  get keysDefinitions(): boolean {
    return this.#definitions.dimensions.size > 0 || this.#definitions.where.size > 0;
  }

  /**
   * The dimension that stores the expression whose definition key is `key`
   * (see {@link RollupOfferDefinitions.dimensions}), or `undefined`.
   */
  dimensionDefinedAs(key: string): string | undefined {
    return this.#definitions.dimensions.get(key);
  }

  /** Whether every stored row holds the conjunct whose definition key is `key`. */
  storesWhere(key: string): boolean {
    return this.#whereDefinitions.has(key);
  }

  /**
   * The definition key of the stored conjunct whose structural key is
   * `structural` (see {@link RollupOfferDefinitions.where}), or `undefined`.
   */
  storedWhereDefinition(structural: string): string | undefined {
    return this.#definitions.where.get(structural);
  }

  /**
   * What the target stores of the measure filter condition whose structural
   * key is `key`: its filter column, or the dimensions that compute it.
   * `undefined` for another conjunct.
   */
  storedCondition(key: string): RollupStoredCondition | undefined {
    return this.#conditions.get(key);
  }

  /** The stored column of the state whose key is `key` (see {@link RollupInlineState}), or `undefined`. */
  storedState(key: string): string | undefined {
    return this.#states.get(key);
  }

  /** Passes the scalars of the names, the derived bodies, the filters and the relation to `mark`. */
  markInterned(mark: InternedMark): void {
    for (const dimension of this.dimensions.values()) {
      mark.value(dimension.scalar);
    }
    for (const derived of this.derived.values()) {
      if ('body' in derived) {
        mark.value(derived.body);
      }
    }
    for (const measure of this.measures.values()) {
      mark.value(measure.scalar);
    }
    mark.value(this.filters);
    for (const computed of this.computed) {
      mark.value(computed.condition);
      mark.value(computed.expression);
    }
    mark.value(this.keptRows);
    mark.value(this.relation);
  }

  /** Disposes {@link relation}. */
  [Symbol.dispose](): void {
    this.relation?.[Symbol.dispose]();
  }

  /**
   * Whether the value of the dimension or derived scalar `name` is constant
   * within each series (`series`) or each epoch of a series (`epoch`).
   */
  constantWithin(name: string, within: 'series' | 'epoch'): boolean {
    const dimension = this.dimensions.get(name);
    if (dimension !== undefined) {
      return dimension[within];
    }
    const derived = this.derived.get(name);
    return derived !== undefined && 'body' in derived && derived[within];
  }

  /**
   * The target columns a level reads for the dimension names `dimensions`,
   * the measure names `measures` and the stored state columns `states` that
   * its inline aggregate calls read: the dimension columns in demand order,
   * the bucket, the filter columns, and the other columns the measures and
   * the calls read in name order, each once. Refuses the first name the
   * rollup does not store or cannot read back.
   */
  columns(
    dimensions: Iterable<string>,
    measures: Iterable<string>,
    states: Iterable<string>,
  ): RollupTargetColumns {
    const columns = new Set<string>();
    for (const name of dimensions) {
      if (!this.dimensions.has(name)) {
        return { refused: `${this.ref} stores no dimension ${name}` };
      }
      columns.add(name);
    }
    columns.add(this.bucket);
    for (const filter of this.filters) {
      columns.add(filter.column);
    }
    const read = new Set<string>();
    for (const name of measures) {
      const measure = this.measures.get(name);
      if (measure === undefined) {
        return { refused: `${this.ref} stores no measure ${name}` };
      }
      if ('refused' in measure) {
        return { refused: measure.refused };
      }
      for (const column of measure.read.columns) {
        if (!columns.has(column)) {
          read.add(column);
        }
      }
    }
    for (const column of states) {
      if (!columns.has(column)) {
        read.add(column);
      }
    }
    return { columns: [...columns, ...[...read].sort()] };
  }
}

/**
 * The offer of `resource` for a rollup declaration, which `build` builds on
 * the first read and the resource node keeps (`ResourceNode.rollupOffer`);
 * `undefined` for a declaration of another kind.
 */
export function rollupOffer(
  resource: ResourceNode,
  build: (resource: ResourceNode) => RollupOffer,
): RollupOffer | undefined {
  return 'rollup' in resource.entry.resource ? resource.rollupOffer(build) : undefined;
}

/**
 * The offers of the rollup declarations reachable from `relation`, enabled
 * and disabled, in the order of `reachableBindings`.
 */
export function rollupOffers(
  relation: ViewRelationNode,
  build: (resource: ResourceNode) => RollupOffer,
): RollupOffer[] {
  const offers: RollupOffer[] = [];
  for (const resource of reachableBindings(relation)) {
    const offer = rollupOffer(resource, build);
    if (offer !== undefined) {
      offers.push(offer);
    }
  }
  return offers;
}

/**
 * The identifiers of a read of `relation` (an offer's
 * {@link RollupOfferPlan.relation}) under the alias `alias` of the level's table from
 * the installed target `table` (`InstalledRollup.table`), which replace those
 * of the spec `TableSpecs` builds over the relation.
 */
export function rollupVariantIdentifiers(
  relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  alias: string,
  table: string,
): Pick<ViewTableSpec, 'alias' | 'table' | 'physical'> {
  return tableIdentifiers(relation.cached, alias, table);
}
