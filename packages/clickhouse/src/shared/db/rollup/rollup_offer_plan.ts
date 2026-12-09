import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { RollupField, RollupResource } from '@noemata/db/resources/db_resource.ts';
import {
  rollupVariants,
  variantName,
} from '@noemata/frames/shared/db/resources/declared_resources.ts';
import { conjunctsOf } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import type { ResourceNode } from '@noemata/frames/shared/db/resources/resource_node.ts';
import { namedRollupVariant } from '@noemata/frames/shared/db/resources/rollup_fields.ts';
import {
  RollupOffer,
  RollupOfferPlan,
  type RollupDeclaredName,
  type RollupDerivedName,
  type RollupMeasureRead,
  type RollupOfferComputedCondition,
  type RollupOfferDerivation,
  type RollupOfferName,
  type RollupOfferPlanner,
  type RollupOfferConjunct,
  type RollupOfferDefinitions,
  type RollupOfferDimension,
  type RollupOfferFilter,
  type RollupOfferMeasure,
  type RollupOfferVariant,
  type RollupReadRequirement,
} from '@noemata/frames/shared/db/resources/rollup_offer.ts';
import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import { rollupReadRelation } from '@noemata/frames/shared/db/resources/rollup_offer_relation.ts';
import {
  counterDefinitionNamed,
  counterNamed,
  scalarMeasure,
  scalarMeasureDefinition,
} from '@noemata/frames/shared/view/measure/measure_scalars.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import {
  ViewExpressionScalarNode,
  ViewMeasureScalarNode,
} from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import { expressionFacts } from '@noemata/sql/compile/expression_facts.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import { columnName } from '@noemata/sql/column_name.ts';
import { expressionText } from '@noemata/sql/expression_text.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { installedRollupOf } from './installed_rollup.ts';
import type { MeasurePlan, RollupReadScalar } from './rollup_measure_plan.ts';
import { QUERY_BOUND_NAMES, ROLLUP_BUCKET } from './rollup_measure_plan.ts';
import {
  plannedRollupFields,
  qualifiedRollupShape,
  rollupBinding,
  rollupVariantShape,
} from './rollup_plan.ts';
import {
  type ClickHouseRollupShape,
  FILTER_DIMENSION,
  PlannedRollup,
  readNames,
} from './rollup_shape.ts';
import { declaredTableKeys, type DeclaredTableKeys } from './table_definition_keys.ts';
import { rollupMeasurePlans } from './rollup_shape.ts';
import type { StateKeys } from './stored_states.ts';
import { tableStateKeys } from './rollup_inline_plan.ts';
import { nondeterministicCallIn } from './nondeterministic_functions.ts';
import { expressionTree } from './rollup_sql.ts';
import { statesRead, type StoredStateLookup } from './rollup_state_reads.ts';

/** A requirement with nothing to require. */
const NO_REQUIREMENT: RollupReadRequirement = { window: false, within: null, nonNullable: [] };

/**
 * Builds the names part of the offer of the rollup declaration `resource`,
 * which plans no measure: the declared dimension and measure names with the
 * source scalar behind each, and the conjuncts of the declaration's `where`.
 * The offer's planner builds the planned part as the deployment `deployment`
 * installs the rollup (see {@link ClickHouseRollupOfferPlanner}).
 * @throws {Error} for a resource that declares no rollup.
 */
export function clickhouseRollupOffer(resource: ResourceNode, deployment: string): RollupOffer {
  const declared = resource.entry.resource;
  if (!('rollup' in declared)) {
    throw new Error(`The resource ${resource.ref} declares no rollup.`);
  }
  const { rollup } = declared;
  const binding = rollupBinding(resource.table.table, rollup, deployment);
  return new RollupOffer({
    ref: resource.ref,
    dimensions: declaredNames(resource, rollup.dimensions, binding),
    measures: declaredNames(resource, rollup.measures, binding),
    where: offerWhere(binding, rollup.where),
    source: resource.viewRelation,
    planner: new ClickHouseRollupOfferPlanner(resource, rollup, binding, deployment),
  });
}

/**
 * The names `fields` lists, in list order, each with the scalar of the source
 * view table behind it, or the scalar of `binding` that an `as` entry defines.
 */
function declaredNames(
  resource: ResourceNode,
  fields: readonly RollupField[],
  binding: ParameterizedViewRelationNode,
): ReadonlyMap<string, RollupDeclaredName> {
  const declared = resource.viewRelation.scalars;
  const names = new Map<string, RollupDeclaredName>();
  for (const field of fields) {
    if (typeof field === 'string') {
      names.set(field, { name: field, scalar: declared.get(field) ?? null, origin: 'declared' });
      continue;
    }
    for (const name of Object.keys(field.as)) {
      names.set(name, { name, scalar: binding.scalars.get(name) ?? null, origin: 'as' });
    }
  }
  return names;
}

/**
 * Plans the offer of a rollup declaration: the measure plans and the parts
 * of the shape that the variants share once, then the shape of each variant,
 * so the variants carry the hashes and targets that `planClickHouseRollups`
 * derives through the same `rollupVariantShape`. The reads read each planned
 * column's state from the column that `rollupStoredColumns` stores it in.
 *
 * The planner holds `binding`, the view table the planning reads, and
 * disposing the planner disposes it.
 */
class ClickHouseRollupOfferPlanner implements RollupOfferPlanner {
  readonly #resource: ResourceNode;
  readonly #rollup: RollupResource;
  readonly #binding: ParameterizedViewRelationNode;
  readonly #deployment: string;

  constructor(
    resource: ResourceNode,
    rollup: RollupResource,
    binding: ParameterizedViewRelationNode,
    deployment: string,
  ) {
    this.#resource = resource;
    this.#rollup = rollup;
    this.#binding = binding;
    this.#deployment = deployment;
  }

  /** Passes the binding to `mark`; the resource node is marked by the relation that keeps it. */
  markInterned(mark: InternedMark): void {
    mark.node(this.#binding);
  }

  [Symbol.dispose](): void {
    this.#binding[Symbol.dispose]();
  }

  plan(offer: RollupOffer): RollupOfferPlan {
    const resource = this.#resource;
    const rollup = this.#rollup;
    const binding = this.#binding;
    const planned = new PlannedRollup(binding, plannedRollupFields(rollup));
    const { variants, first } = offerVariants(resource, rollup, planned, this.#deployment);
    const keys = declaredTableKeys(binding);
    const series = new SeriesMembers(binding, keys);
    const dimensions = offerDimensions(offer, binding, series);
    const derived = offerDerived(offer, binding, dimensions);
    const reads = new MeasureReads(planned, dimensions, series, tableStateKeys(binding));
    const measures = reads.measures(resource, offer, derived);
    return new RollupOfferPlan(offer.ref, {
      dimensions,
      derived,
      measures,
      filters: first === undefined ? [] : offerFilters(first),
      computed: computedConditions(planned),
      keptRows: keptRows(planned),
      states: reads.states,
      definitions: offerDefinitions(offer, resource, binding, keys),
      bucket: ROLLUP_BUCKET,
      variants,
      relation:
        first === undefined
          ? undefined
          : rollupReadRelation(
              resource.table.table,
              first.target,
              new Map([...derivedScalars(binding, derived), ...reads.scalars(measures)]),
              ROLLUP_BUCKET,
            ),
    });
  }
}

/**
 * Returns the planned shape for each accepted variant of `rollup`, ordered
 * finest first, and the first shape. A cascade uses its finer variant's shape.
 */
function offerVariants(
  resource: ResourceNode,
  rollup: RollupResource,
  planned: PlannedRollup,
  deployment: string,
): {
  variants: RollupOfferVariant[];
  shapes: ReadonlyMap<string, ClickHouseRollupShape>;
  first: ClickHouseRollupShape | undefined;
} {
  const { key: entry } = resource.entry;
  const shapes = new Map<string, ClickHouseRollupShape>();
  let first: ClickHouseRollupShape | undefined;
  const variants = rollupVariants(rollup).map(
    ({ key, finer, rollup: variant }): RollupOfferVariant => {
      const base = {
        name: variantName(resource.ref, key),
        key,
        finer: finer === undefined ? undefined : variantName(resource.ref, finer),
      };
      let source: { name: string; shape: ClickHouseRollupShape } | undefined;
      if (finer !== undefined) {
        const shape = shapes.get(finer);
        if (shape === undefined) {
          return { ...base, refused: [`the finer variant ${entry}/${finer} is refused`] };
        }
        source = { name: `${entry}/${finer}`, shape };
      }
      const result = rollupVariantShape(
        planned,
        resource.path,
        `${entry}/${key}`,
        namedRollupVariant(variant),
        source,
      );
      if ('refused' in result) {
        return { ...base, refused: result.refused };
      }
      const shape = qualifiedRollupShape(result.shape, deployment);
      shapes.set(key, shape);
      first ??= shape;
      return {
        ...base,
        grain: shape.grain,
        grainMs: shape.grainMs,
        hash: shape.hash,
        target: shape.target,
      };
    },
  );
  return { variants, shapes, first };
}

/**
 * Returns the rollups installation accepts for `resource` and `deployment`.
 * Each returned rollup is ready, not retired, has no nullable target columns,
 * and covers `covered`. Returns an empty list for another declaration kind or
 * when installation refuses every variant.
 */
export function clickhouseInstalledRollups(
  resource: ResourceNode,
  deployment: string,
  covered: { readonly fromMs: number; readonly toMs: number },
): readonly InstalledRollup[] {
  const declared = resource.entry.resource;
  if (!('rollup' in declared)) {
    return [];
  }
  const { rollup } = declared;
  using binding = rollupBinding(resource.table.table, rollup, deployment);
  const planned = new PlannedRollup(binding, plannedRollupFields(rollup));
  const { variants, shapes } = offerVariants(resource, rollup, planned, deployment);
  const targets = new Map([...shapes.values()].map((shape) => [shape.target, shape]));
  return variants.flatMap((variant) => {
    const shape = shapes.get(variant.key);
    if (shape === undefined) {
      return [];
    }
    return [
      installedRollupOf(shape, {
        owner: { declaration: variant.name, frame_id: resource.frameId },
        finer: 'rollup' in shape.source ? (targets.get(shape.source.rollup.target) ?? null) : null,
        covered: { fromMs: covered.fromMs, toMs: covered.toMs },
        ready: true,
        nullableColumns: NO_NULLABLE_COLUMNS,
      }),
    ];
  });
}

const NO_NULLABLE_COLUMNS: ReadonlySet<string> = new Set();

/**
 * The filter dimensions of `shape`, with the names each condition reads. The
 * filter dimensions do not depend on the grain, and a cascade stores those of
 * its source.
 */
function offerFilters(shape: ClickHouseRollupShape): RollupOfferFilter[] {
  return shape.dimensions
    .filter(({ name }) => name.startsWith(FILTER_DIMENSION))
    .map(({ name, expression }) => ({
      column: name,
      condition: { node: expression, names: readNames(expression) },
    }));
}

/** The conditions of the measures' filters of `planned` that its declared dimensions compute. */
function computedConditions(planned: PlannedRollup): RollupOfferComputedCondition[] {
  const { parts } = planned;
  if ('refused' in parts) {
    return [];
  }
  return parts.measured.value.computed.map(({ condition, expression }) => ({
    condition: { node: condition, names: readNames(condition) },
    expression,
    names: readNames(expression),
  }));
}

/** The conjuncts of the filter of the measures of `planned`, which the rollup keeps rows by. */
function keptRows(planned: PlannedRollup): RollupOfferConjunct[] {
  const { parts } = planned;
  if ('refused' in parts) {
    return [];
  }
  return conjunctsOf(parts.measured.value.where).map((conjunct) => ({
    node: conjunct,
    names: readNames(conjunct),
  }));
}

/** The conjuncts of the declaration's `where`, parsed with the builders of `binding`. */
function offerWhere(
  binding: ParameterizedViewRelationNode,
  where: string | undefined,
): RollupOfferConjunct[] {
  if (where === undefined) {
    return [];
  }
  const node = clickhouseDialect.parseExpressionOrRaw(binding.cached, where);
  if (NodeRead.of(node).view().kind === 'syntax') {
    return [];
  }
  return conjunctsOf(node).map((conjunct) => ({ node: conjunct, names: readNames(conjunct) }));
}

/**
 * The physical columns of the source table's series parts, and whether an
 * expression of the table reads only those columns.
 */
class SeriesMembers {
  readonly #binding: ParameterizedViewRelationNode;
  readonly #keys: DeclaredTableKeys;
  /** The physical columns of the identity and the descriptive fields; `undefined` for a table of rows. */
  readonly series: ReadonlySet<string> | undefined;
  /** {@link series} with the columns of the accumulation start. */
  readonly epoch: ReadonlySet<string> | undefined;

  constructor(binding: ParameterizedViewRelationNode, keys: DeclaredTableKeys) {
    this.#binding = binding;
    this.#keys = keys;
    const { timeseries } = binding;
    if (timeseries === undefined) {
      this.series = undefined;
      this.epoch = undefined;
      return;
    }
    this.series = this.#columnsOf([...timeseries.identity, ...(timeseries.descriptive ?? [])]);
    const start = timeseries.accumulationStart;
    this.epoch =
      this.series === undefined || start === undefined
        ? this.series
        : this.#union(this.series, this.#columnsOf([start]));
  }

  /**
   * The physical columns `nodes` read once expanded over the source table,
   * or `undefined` when one does not expand.
   */
  #columnsOf(nodes: readonly QueryExpressionNode[]): ReadonlySet<string> | undefined {
    const keys = this.#keys;
    if ('refused' in keys) {
      return undefined;
    }
    const columns = new Set<string>();
    for (const node of nodes) {
      const expanded = keys.keys.expand(this.#binding.bind(node));
      if ('refused' in expanded) {
        return undefined;
      }
      for (const name of readNames(expanded.expression)) {
        columns.add(name);
      }
    }
    return columns;
  }

  #union(left: ReadonlySet<string>, right: ReadonlySet<string> | undefined): ReadonlySet<string> {
    return right === undefined ? left : new Set([...left, ...right]);
  }

  /** Whether `node` reads only columns of `members`. */
  within(node: QueryExpressionNode, members: ReadonlySet<string> | undefined): boolean {
    if (members === undefined) {
      return false;
    }
    const columns = this.#columnsOf([node]);
    return columns !== undefined && [...columns].every((column) => members.has(column));
  }

  /** Whether `node` is a conjunct of the source table's predicate. */
  inTableWhere(node: QueryExpressionNode): boolean {
    const keys = this.#keys;
    if ('refused' in keys) {
      return false;
    }
    const key = keys.keys.key(node);
    return (
      key !== undefined &&
      conjunctsOf(keys.spec.where).some((conjunct) => keys.keys.key(conjunct) === key)
    );
  }
}

/** The declared dimensions of `offer`, with what keeps each value within a series. */
function offerDimensions(
  offer: RollupOffer,
  binding: ParameterizedViewRelationNode,
  series: SeriesMembers,
): ReadonlyMap<string, RollupOfferDimension> {
  const dimensions = new Map<string, RollupOfferDimension>();
  for (const [name, declared] of offer.dimensions) {
    const node = binding.cached.syntax.expression(name).parse(clickhouseDialect.context);
    dimensions.set(name, {
      ...declared,
      series: series.within(node, series.series),
      epoch: series.within(node, series.epoch),
    });
  }
  return dimensions;
}

/**
 * The definition keys of the dimensions of `offer` that store an expression
 * and of the conjuncts every stored row holds, keyed with `keys`, the
 * declared table keys of `binding`.
 */
function offerDefinitions(
  offer: RollupOffer,
  resource: ResourceNode,
  binding: ParameterizedViewRelationNode,
  keys: DeclaredTableKeys,
): RollupOfferDefinitions {
  const dimensions = new Map<string, string>();
  const where = new Map<string, string>();
  if ('refused' in keys) {
    return { dimensions, where };
  }
  for (const [name, declared] of offer.dimensions) {
    if (declared.origin !== 'as' && !(declared.scalar instanceof ViewExpressionScalarNode)) {
      continue;
    }
    const key = keys.keys.key(
      binding.cached.syntax.expression(name).parse(clickhouseDialect.context),
    );
    if (key !== undefined && !dimensions.has(key)) {
      dimensions.set(key, name);
    }
  }
  for (const node of [
    ...conjunctsOf(resource.table.table.where),
    ...offer.where.map((conjunct) => conjunct.node),
  ]) {
    const key = keys.keys.key(node);
    if (key !== undefined) {
      where.set(NodeRead.of(node).structuralKey, key);
    }
  }
  return { dimensions, where };
}

/**
 * The derived scalars of `offer` (`RollupOffer.derived`) with their bodies
 * bound to the host route, or why the target cannot define one: a scalar
 * that calls a non-deterministic function, such as `rand()`, can give a
 * stored row another value than each row it aggregates, and a scalar that
 * reads a refused one is refused as well.
 */
function offerDerived(
  offer: RollupOffer,
  binding: ParameterizedViewRelationNode,
  dimensions: ReadonlyMap<string, RollupOfferDimension>,
): ReadonlyMap<string, RollupOfferDerivation> {
  const derived = new Map<string, RollupOfferDerivation>();
  const decide = (named: RollupDerivedName): RollupOfferDerivation => {
    const known = derived.get(named.name);
    if (known !== undefined) {
      return known;
    }
    const { name, reads, through } = named;
    const scalar = binding.scalars.get(name);
    let decided: RollupOfferDerivation;
    if (!(scalar instanceof ViewExpressionScalarNode)) {
      decided = { name, refused: `${name} is no expression scalar of the view table` };
    } else {
      const body = binding.bind(scalar.expression);
      const call = nondeterministicCallIn(expressionTree(body));
      const refusedThrough = through.find(
        (other) => 'refused' in decide(offer.derived.get(other)!),
      );
      decided =
        call !== undefined
          ? {
              name,
              refused: `the scalar ${name} calls ${call}, which can return a different value for each row`,
            }
          : refusedThrough !== undefined
            ? {
                name,
                refused: `the scalar ${name} reads ${refusedThrough}, which the rollup cannot define`,
              }
            : {
                name,
                reads,
                through,
                body,
                series: reads.every((read) => dimensions.get(read)?.series === true),
                epoch: reads.every((read) => dimensions.get(read)?.epoch === true),
              };
    }
    derived.set(name, decided);
    return decided;
  };
  for (const named of offer.derived.values()) {
    decide(named);
  }
  return derived;
}

/** The scalars of the read relation that define the derived scalars of `derived` with their bodies. */
function derivedScalars(
  binding: ParameterizedViewRelationNode,
  derived: ReadonlyMap<string, RollupOfferDerivation>,
): Map<string, ViewExpressionScalarNode> {
  const scalars = new Map<string, ViewExpressionScalarNode>();
  for (const derivation of derived.values()) {
    const scalar = binding.scalars.get(derivation.name);
    if ('body' in derivation && scalar instanceof ViewExpressionScalarNode) {
      scalars.set(derivation.name, scalar.withExpression(derivation.body));
    }
  }
  return scalars;
}

/** The read of a measure the target can read back. */
interface PlannedRead {
  read: RollupMeasureRead;
}

/**
 * The reads of a rollup's measures from the columns `rollupStoredColumns`
 * stores, the refusal of each measure the target cannot read back, and the
 * aggregate scalars of the source table that read only stored measures.
 */
class MeasureReads {
  readonly #binding: ParameterizedViewRelationNode;
  readonly #dimensions: ReadonlyMap<string, RollupOfferDimension>;
  readonly #series: SeriesMembers;
  readonly #plans: Map<string, MeasurePlan>;
  readonly #refused: Map<string, string>;
  readonly #renames: Map<string, string>;
  /** The keys the stored and the planned states are compared by. */
  readonly #keys: StateKeys;
  /** The stored column of each state, by its {@link StateKeys} key. */
  readonly #stored: ReadonlyMap<string, string>;
  /** The reads of each planned measure from the stored columns. */
  readonly #planned: ReadonlyMap<string, readonly RollupReadScalar[]>;
  /** Why the view table cannot be read by a materialized view; every measure is refused for it. */
  readonly #unreadable: string | undefined;
  /** The reads decided so far, by measure name. */
  readonly #decided = new Map<string, PlannedRead | { refused: string }>();
  /** The reads by scalar name, in the order the measures read them. */
  readonly #reads = new Map<string, RollupReadScalar>();

  constructor(
    planned: PlannedRollup,
    dimensions: ReadonlyMap<string, RollupOfferDimension>,
    series: SeriesMembers,
    keys: StateKeys,
  ) {
    this.#binding = planned.table;
    this.#dimensions = dimensions;
    this.#series = series;
    this.#keys = keys;
    const { parts } = planned;
    if ('refused' in parts) {
      this.#plans = new Map();
      this.#refused = new Map();
      this.#renames = new Map();
      this.#stored = new Map();
      this.#planned = new Map();
      this.#unreadable = parts.refused;
    } else {
      this.#plans = new Map(parts.plans.value);
      this.#refused = new Map(parts.measureRefusals);
      this.#renames = new Map(parts.stored.renames);
      const stored = new Map<string, string>();
      for (const column of parts.stored.columns) {
        const key = keys.key(column);
        // Two columns of one definition and different spellings both hold the state.
        if (!stored.has(key)) {
          stored.set(key, column.name);
        }
      }
      this.#stored = stored;
      this.#planned = parts.reads;
      this.#unreadable = undefined;
    }
  }

  /** The stored column of each state, by its {@link StateKeys} key. */
  get states(): ReadonlyMap<string, string> {
    return this.#stored;
  }

  /**
   * The declared measures, the measures they depend on, and the served
   * aggregates. `derived` holds the derived scalars a condition of a
   * conditional aggregate may read.
   */
  measures(
    resource: ResourceNode,
    offer: RollupOffer,
    derived: ReadonlyMap<string, RollupOfferDerivation>,
  ): ReadonlyMap<string, RollupOfferMeasure> {
    const declared = resource.viewRelation.scalars;
    const measures = new Map<string, RollupOfferMeasure>();
    const add = (named: RollupOfferName) => {
      const decided = this.#decide(named.name);
      measures.set(
        named.name,
        'refused' in decided
          ? { ...named, refused: decided.refused }
          : { ...named, read: decided.read },
      );
    };
    for (const named of offer.measures.values()) {
      add(named);
    }
    for (const name of [...this.#plans.keys()]) {
      if (!measures.has(name)) {
        add({ name, scalar: declared.get(name) ?? null, origin: 'stored' });
      }
    }
    // A measure of the table that no field names reads the states the rollup stores for others.
    for (const [name, scalar] of this.#binding.scalars) {
      if (
        this.#unreadable === undefined &&
        !measures.has(name) &&
        scalar instanceof ViewMeasureScalarNode &&
        this.#storedStates(name)
      ) {
        add({ name, scalar: declared.get(name) ?? null, origin: 'served' });
      }
    }
    // An aggregate scalar that calls an aggregate function reads the states of its calls.
    for (const [name, read] of this.#servedByStates(measures, derived)) {
      measures.set(name, { name, scalar: declared.get(name) ?? null, origin: 'served', read });
    }
    for (const [name, read] of this.#served(measures)) {
      measures.set(name, { name, scalar: declared.get(name) ?? null, origin: 'served', read });
    }
    return measures;
  }

  /** The read scalars of the readable measures, as the scalars of the target's view table. */
  scalars(
    measures: ReadonlyMap<string, RollupOfferMeasure>,
  ): ReadonlyMap<string, ViewExpressionScalarNode> {
    const scalars = new Map<string, ViewExpressionScalarNode>();
    const { dialect } = this.#binding.viewRelation;
    for (const measure of measures.values()) {
      if ('refused' in measure) {
        continue;
      }
      for (const name of measure.read.scalars) {
        if (scalars.has(name)) {
          continue;
        }
        const authored = this.#binding.scalars.get(name);
        const read = this.#reads.get(name);
        if (read === undefined) {
          // A served aggregate reads the stored measures by name with its own body.
          if (authored instanceof ViewExpressionScalarNode) {
            scalars.set(name, authored.withExpression(this.#binding.bind(authored.expression)));
          }
          continue;
        }
        scalars.set(
          name,
          new ViewExpressionScalarNode(
            {
              title: authored?.title ?? read.name,
              expression: read.expression,
              derived: true,
              ...(read.internal ? { internal: true as const } : {}),
              ...(authored?.format !== undefined ? { format: authored.format } : {}),
            },
            dialect.query,
          ),
        );
      }
    }
    return scalars;
  }

  /**
   * Whether the rollup stores every state of the measure `name` and of the
   * measures it depends on: each planned column of theirs has the merge and
   * the bound insert of a stored column. Adds their plans and the renames of
   * their columns to those of the declared measures.
   */
  #storedStates(name: string): boolean {
    const { plans, refused } = rollupMeasurePlans([name], this.#binding);
    if (refused.size > 0) {
      return false;
    }
    const renames = new Map<string, string>();
    for (const [planned, plan] of plans) {
      if (this.#plans.has(planned)) {
        continue;
      }
      for (const column of plan.columns) {
        const stored = this.#stored.get(
          this.#keys.key({ ...column, insert: this.#binding.bind(column.insert) }),
        );
        if (stored === undefined) {
          return false;
        }
        renames.set(column.name, stored);
      }
    }
    for (const [planned, plan] of plans) {
      if (!this.#plans.has(planned)) {
        this.#plans.set(planned, plan);
      }
    }
    for (const [from, to] of renames) {
      this.#renames.set(from, to);
    }
    return true;
  }

  /**
   * The aggregate expression scalars of the source table that no measure of
   * the rollup names and whose bodies call aggregate functions, read from the
   * stored states of their calls (see `statesRead`), with their reads. A
   * call's own states are compared by {@link StateKeys}. A conditional call
   * whose own states the rollup does not store reads the states of its form
   * without the condition when the condition reads only dimensions listed by
   * their source names and derived scalars.
   */
  #servedByStates(
    measures: ReadonlyMap<string, RollupOfferMeasure>,
    derived: ReadonlyMap<string, RollupOfferDerivation>,
  ): Map<string, RollupMeasureRead> {
    const served = new Map<string, RollupMeasureRead>();
    if (this.#unreadable !== undefined) {
      return served;
    }
    const binding = this.#binding;
    const lookup: StoredStateLookup = {
      stored: (column) =>
        this.#stored.get(this.#keys.key({ ...column, insert: binding.bind(column.insert) })),
      conditionColumns: (name) => {
        if (this.#dimensions.get(name)?.origin === 'declared') {
          return [name];
        }
        const derivation = derived.get(name);
        return derivation !== undefined && 'body' in derivation ? derivation.reads : undefined;
      },
    };
    for (const [name, aggregate] of binding.viewRelation.preparation().result.aggregates) {
      const scalar = binding.scalars.get(name);
      if (
        measures.has(name) ||
        aggregate.derived ||
        !(scalar instanceof ViewExpressionScalarNode)
      ) {
        continue;
      }
      const body = binding.bind(scalar.expression);
      const facts = expressionFacts(body, clickhouseDialect.context);
      if (!facts.aggregate || facts.window) {
        continue;
      }
      const read = statesRead(name, expressionTree(body), binding, lookup);
      if (read === undefined) {
        continue;
      }
      this.#reads.set(name, { name, expression: read.read, internal: false });
      served.set(name, { columns: read.columns, scalars: [name], requires: NO_REQUIREMENT });
    }
    return served;
  }

  /** The read of the measure `name`, or why the target cannot read it back. */
  #decide(name: string): PlannedRead | { refused: string } {
    let decided = this.#decided.get(name);
    if (decided === undefined) {
      // A cycle of dependencies refuses the measure that closes it.
      this.#decided.set(name, { refused: `${name} depends on itself` });
      decided = this.#plan(name);
      this.#decided.set(name, decided);
    }
    return decided;
  }

  #plan(name: string): PlannedRead | { refused: string } {
    if (this.#unreadable !== undefined) {
      return {
        refused: `measure ${name} reads a view table the rollup cannot read: ${this.#unreadable}`,
      };
    }
    const plan = this.#plans.get(name);
    if (plan === undefined) {
      return { refused: this.#refused.get(name) ?? `${name} is not a measure of the rollup` };
    }
    const refused = this.#requirementRefusal(name, plan);
    if (refused !== undefined) {
      return { refused };
    }
    const columns = new Set(
      plan.columns.map((column) => this.#renames.get(column.name) ?? column.name),
    );
    const scalars = new Set<string>();
    let requires = this.#requirement(name, [...columns]);
    for (const dependency of plan.dependencies) {
      const read = this.#decide(dependency);
      if ('refused' in read) {
        return { refused: `measure ${name} reads ${dependency}: ${read.refused}` };
      }
      read.read.columns.forEach((column) => columns.add(column));
      read.read.scalars.forEach((scalar) => scalars.add(scalar));
      requires = merged(requires, read.read.requires);
    }
    const reads = this.#planned.get(name) ?? plan.read(this.#renames);
    for (const read of reads) {
      const known = this.#reads.get(read.name);
      if (
        known !== undefined &&
        structuralKey(known.expression) !== structuralKey(read.expression)
      ) {
        return {
          refused: `measure ${name} reads ${read.name}, which another measure reads otherwise`,
        };
      }
      this.#reads.set(read.name, read);
      scalars.add(read.name);
      // A read of a series reads its identity, which the target stores as dimensions.
      for (const column of readNames(read.expression)) {
        if (this.#dimensions.has(column)) {
          columns.add(column);
        }
      }
    }
    const window = reads.some((read) =>
      [...readNames(read.expression)].some((name) => QUERY_BOUND_NAMES.has(name)),
    );
    return {
      read: {
        columns: [...columns],
        scalars: [...scalars],
        requires: window ? { ...requires, window } : requires,
      },
    };
  }

  /**
   * Why the dimensions of the rollup cannot read the measure `name` back:
   * a measure that folds per series needs the series identity among the
   * dimensions, one that differences a cumulative value needs the
   * accumulation start, a sketch cannot give an exact answer, and a series
   * read needs a counter filter that keeps whole series.
   */
  #requirementRefusal(name: string, plan: MeasurePlan): string | undefined {
    const { timeseries } = this.#binding;
    const parts = timeseries?.identity ?? [];
    const identity = parts.map((part) => columnName(part, clickhouseDialect));
    if (
      plan.requires.series &&
      !identity.every((part) => part !== undefined && this.#dimensions.has(part))
    ) {
      return `measure ${name} folds per series and needs the identity (${parts.map((part) => expressionText(part, clickhouseDialect)).join(', ')}) among the dimensions`;
    }
    const start = timeseries?.accumulationStart;
    const startName = start === undefined ? undefined : columnName(start, clickhouseDialect);
    if (plan.requires.epoch && (startName === undefined || !this.#dimensions.has(startName))) {
      return `measure ${name} differences a cumulative value and needs the accumulation start${start === undefined ? '' : ` ${expressionText(start, clickhouseDialect)}`} among the dimensions`;
    }
    const approximated = plan.approximated[0];
    if (approximated !== undefined) {
      const stored = plan.measure.leaves.find((leaf) => leaf.function === approximated);
      return `measure ${name}: ${approximated} over a ${stored?.state ?? 'sketch'} state`;
    }
    const counter = this.#seriesCounter(name);
    if (counter === undefined) {
      return undefined;
    }
    const members = counter.cumulative ? this.#series.epoch : this.#series.series;
    const filter = counter.filter;
    if (
      filter !== undefined &&
      conjunctsOf(filter).some(
        (conjunct) =>
          !this.#series.inTableWhere(conjunct) && !this.#series.within(conjunct, members),
      )
    ) {
      return `measure ${name} has a counter filter that can remove samples within a series; stored sample states cannot preserve its predecessor samples`;
    }
    return undefined;
  }

  /**
   * The counter of a measure whose read differences consecutive samples of a
   * series across rollup rows: a rate, or a cumulative counter without an
   * accumulation start. `undefined` for any other measure.
   */
  #seriesCounter(
    name: string,
  ): { cumulative: boolean; filter: QueryExpressionNode | undefined } | undefined {
    const scalars = this.#binding.scalars;
    const scalar = scalars.get(name);
    const measure = scalarMeasure(scalar);
    if (measure === undefined) {
      return undefined;
    }
    const rate = 'rate' in measure;
    const definition =
      'rate' in measure
        ? counterDefinitionNamed(scalars, measure.rate.of)
        : 'counter' in measure
          ? scalarMeasureDefinition(scalar)
          : undefined;
    if (definition === undefined || !('counter' in definition.definition)) {
      return undefined;
    }
    const cumulative = definition.definition.counter.temporality === 'cumulative';
    if (!rate && (!cumulative || this.#binding.timeseries?.accumulationStart !== undefined)) {
      return undefined;
    }
    const filter = definition.operand('where');
    return {
      cumulative,
      filter:
        filter === undefined
          ? undefined
          : this.#binding.bind(filter.parse(clickhouseDialect.context)),
    };
  }

  /** What a level must satisfy to read the measure `name`, apart from what its dependencies require. */
  #requirement(name: string, columns: readonly string[]): RollupReadRequirement {
    const counter = this.#seriesCounter(name);
    const nullable = counterNamed(this.#binding.scalars, name);
    const nonNullable =
      nullable !== undefined && nullable.temporality === 'cumulative' && nullable.nullable !== false
        ? columns
        : [];
    if (counter === undefined && nonNullable.length === 0) {
      return NO_REQUIREMENT;
    }
    return {
      window: false,
      within:
        counter === undefined
          ? null
          : counter.cumulative && this.#binding.timeseries?.accumulationStart !== undefined
            ? 'epoch'
            : 'series',
      nonNullable,
    };
  }

  /**
   * The aggregate expression scalars of the source table that no measure of
   * the rollup names and whose bodies call no aggregate function and read
   * only readable measures and other served aggregates, with their reads. A
   * scalar is an aggregate when the view table's classification, which
   * lowers the measures, classifies it as one.
   */
  #served(measures: ReadonlyMap<string, RollupOfferMeasure>): Map<string, RollupMeasureRead> {
    const binding = this.#binding;
    const readable = new Map<string, RollupMeasureRead>();
    for (const measure of measures.values()) {
      if ('read' in measure) {
        readable.set(measure.name, measure.read);
      }
    }
    const candidates = new Map<string, ReadonlySet<string>>();
    // The view table's classification lowers its measures, so a scalar that reads only
    // measures, such as `MemUsedBytes / nullif(MemBytes, 0)`, is an aggregate there.
    for (const name of binding.viewRelation.preparation().result.aggregates.keys()) {
      const scalar = binding.scalars.get(name);
      if (measures.has(name) || !(scalar instanceof ViewExpressionScalarNode)) {
        continue;
      }
      const body = binding.bind(scalar.expression);
      const facts = expressionFacts(body, clickhouseDialect.context);
      if (facts.aggregate || facts.window) {
        continue;
      }
      candidates.set(name, readNames(body));
    }
    const served = new Map<string, RollupMeasureRead>();
    for (let grew = true; grew;) {
      grew = false;
      for (const [name, names] of candidates) {
        if (served.has(name)) {
          continue;
        }
        const reads = [...names].map((read) => readable.get(read) ?? served.get(read));
        if (reads.length === 0 || reads.some((read) => read === undefined)) {
          continue;
        }
        const read = servedRead(name, reads as RollupMeasureRead[]);
        served.set(name, read);
        grew = true;
      }
    }
    return served;
  }
}

/** The read of a served aggregate `name` over the reads of the names it reads. */
function servedRead(name: string, reads: readonly RollupMeasureRead[]): RollupMeasureRead {
  const columns = new Set<string>();
  const scalars = new Set<string>();
  let requires = NO_REQUIREMENT;
  for (const read of reads) {
    read.columns.forEach((column) => columns.add(column));
    read.scalars.forEach((scalar) => scalars.add(scalar));
    requires = merged(requires, read.requires);
  }
  scalars.add(name);
  return { columns: [...columns], scalars: [...scalars], requires };
}

/** The requirement that holds both `left` and `right`. */
function merged(left: RollupReadRequirement, right: RollupReadRequirement): RollupReadRequirement {
  if (right === NO_REQUIREMENT) {
    return left;
  }
  if (left === NO_REQUIREMENT) {
    return right;
  }
  return {
    window: left.window || right.window,
    within:
      left.within === 'series' || right.within === 'series'
        ? 'series'
        : (left.within ?? right.within),
    nonNullable: [...new Set([...left.nonNullable, ...right.nonNullable])],
  };
}
