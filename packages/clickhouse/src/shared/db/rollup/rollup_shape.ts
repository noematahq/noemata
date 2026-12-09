import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { NamedRollupVariant } from '@noemata/db/resources/db_resource.ts';
import {
  cascadeGrainRefusal,
  parseRollupGrain,
} from '@noemata/frames/shared/db/resources/rollup_grain.ts';
import type {
  RollupDimension,
  RollupMeasure,
  RollupShape,
} from '@noemata/frames/shared/db/resources/rollup_shape.ts';
import {
  type ViewScalarNode,
  ViewMeasureScalarNode,
} from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import type { ViewRelationTimeseries } from '@noemata/frames/shared/view/model/view_relation_node.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { InstalledRollupDefinition } from '@noemata/db/resources/installed_resources.ts';
import {
  conjunctsOf,
  definitionKey,
  disjunctsOf,
} from '@noemata/frames/shared/db/resources/definition_keys.ts';
import { and, tableScopeUnion } from '@noemata/sql/compile/narrowing.ts';
import { rewriteExpression } from '@noemata/sql/compile/rewrite_expression.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { expressionFacts } from '@noemata/sql/compile/expression_facts.ts';
import { levelReferences, referencedNames } from '@noemata/sql/compile/references.ts';
import type { QueryExpressionNode, QueryBuilder } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { columnName } from '@noemata/sql/column_name.ts';
import { expressionText } from '@noemata/sql/expression_text.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { workflowDurationInterval } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { resourceTableSource } from '@noemata/frames/shared/db/resources/resource_table_source.ts';
import type { MeasurePlan, RollupColumn, RollupReadScalar } from './rollup_measure_plan.ts';
import { planRollupMeasure, QUERY_BOUND_NAMES, ROLLUP_BUCKET } from './rollup_measure_plan.ts';
import { nondeterministicCallIn } from './nondeterministic_functions.ts';
import { call, expressionNode, expressionTree, ident, number } from './rollup_sql.ts';
import { sessionDependenceOf } from './session_dependence.ts';
import { mergeEncoding } from './stored_states.ts';
import { declaredTableKeys, type ExpandedTable } from './table_definition_keys.ts';

/** A rollup dimension and the expression the rollup query stores in it. */
export interface ClickHouseRollupDimension extends RollupDimension {
  /**
   * What the rollup query selects for the dimension: the dimension's
   * expression over the source rows, or the column of the source rollup a
   * cascade reads.
   */
  insert: QueryExpressionNode;
}

/** A dimension as the declaration resolves it, before its definition is expanded. */
type DeclaredDimension = Omit<ClickHouseRollupDimension, 'definition'>;

/** A row scalar of the source table that the rollup query computes for each source row. */
export interface ClickHouseRollupRowScalar {
  name: string;
  expression: QueryExpressionNode;
}

/** Physical source of a rollup. */
export type ClickHouseRollupSource =
  { table: { name: string; timestamp: string } } | { rollup: { target: string; grainMs: number } };

/** ClickHouse names and expressions derived from a rollup declaration. */
export interface ClickHouseRollupShape extends RollupShape {
  /** The declaration's name suffix. */
  name: string;
  /** The hashed target table, `<namespace>_rollup_<name>__<hash8>`. */
  target: string;
  /** The materialized view that fills the target from new source rows. */
  materializedView: string;
  /** The stable view name, `<namespace>_rollup_<name>`. */
  stable: string;
  source: ClickHouseRollupSource;
  dimensions: readonly ClickHouseRollupDimension[];
  /**
   * The view table's predicate on source rows; `undefined` for a cascade,
   * whose source rollup applied it and does not store the columns it reads.
   */
  rowWhere: QueryExpressionNode | undefined;
  /** The source table's row scalars the stored columns read, in dependency order. */
  rowScalars: readonly ClickHouseRollupRowScalar[];
  columns: readonly RollupColumn[];
  /** The scalars that read each stored measure back from the target. */
  reads: ReadonlyMap<string, readonly RollupReadScalar[]>;
  /** The table's sample shape, carried to the read binding when the dimensions hold its identity. */
  timeseries: ViewRelationTimeseries | undefined;
  retention: TimeInterval | undefined;
  /** What the rollup stores over the source table's physical columns, recorded in the ledger at install. */
  definition: InstalledRollupDefinition;
  /** The keys of {@link definition} that the hash reads, which a cascade over this rollup hashes. */
  keys: RollupDefinitionKeys;
}

/** One `rollup` entry of a resources file with what it resolves against. */
export interface RollupDeclaration extends RollupDefinition {
  /** The prefix of the rollup's object names. */
  namespace: string;
}

/** What decides a rollup's stored rows and how they are read, apart from the names of its physical objects. */
export interface RollupDefinition {
  /** The declaration's name suffix, such as `entry_red_1m_3fa2c1`. */
  name: string;
  /** The variant, with the scalars it defines under `as` among the scalars of `table`. */
  rollup: NamedRollupVariant;
  /**
   * The view table the rollup belongs to, bound to the route values of the
   * resources file, before its measures are lowered.
   */
  table: ParameterizedViewRelationNode;
  /** The shape of the rollup `rollup.finer` names; required when it is set. */
  source?: ClickHouseRollupShape;
}

/** Derived rollup shape or refusal reasons. */
export type RollupShapeResult = { shape: ClickHouseRollupShape } | { refused: readonly string[] };

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Prefix for dimensions that store measure-filter conditions. */
export const FILTER_DIMENSION = '__nm_filter_';

/** The names an expression reads at its own level, each qualified path by its joined form. */
const OWN_NAMES = { levels: 'own', values: 'joined', relations: 'joined' } as const;

/**
 * Derives the shape of `declaration`: the grain, the dimensions in sort
 * order, the stored columns of every named measure and of the measures those
 * read, and a content hash over everything that decides the stored rows.
 * Retention is left out of the hash, since a TTL can change in place.
 */
export function clickhouseRollupShape(declaration: RollupDeclaration): RollupShapeResult {
  return variantRollupShape(new PlannedRollup(declaration.table, declaration.rollup), declaration);
}

/**
 * The shape of `declaration`, as {@link clickhouseRollupShape} derives it,
 * from `planned`: the parts that every variant of the declaration shares,
 * planned over `declaration.table` with the dimensions, measures and `where`
 * of `declaration.rollup`.
 */
export function variantRollupShape(
  planned: PlannedRollup,
  declaration: RollupDeclaration,
): RollupShapeResult {
  const base = `${declaration.namespace}_rollup_${safePart(declaration.name)}`;
  return rollupShapeNamed(planned, declaration, (hash) => ({
    target: `${base}__${hash.slice(0, 8)}`,
    stable: base,
  }));
}

/** The keys of a recorded definition that the content hash reads. */
export interface RollupDefinitionKeys {
  timestamp: string;
  /** The key of each dimension's definition, by dimension name. */
  dimensions: ReadonlyMap<string, string>;
  /** The key of each conjunct of the recorded `where`, in order. */
  where: readonly string[];
}

/** The rollup fields that decide what a rollup's variants share. */
export type PlannedRollupFields = Pick<NamedRollupVariant, 'dimensions' | 'measures' | 'where'>;

/**
 * The parts of a rollup's shape that its grain, its retention and the finer
 * variant it reads leave unchanged: the measure plans and stored columns, the
 * dimensions and measure filters over the view table, the rows and row
 * scalars a materialized view of the table reads, the recorded definition and
 * the keys the hash reads, each with the refusals it records. The variants of
 * one declaration share one planned rollup, so a shape derives these parts
 * once per declaration.
 */
export class PlannedRollup {
  readonly table: ParameterizedViewRelationNode;
  /** The parts, or why the table cannot be read by a materialized view. */
  readonly parts: PlannedRollupParts | { refused: string };
  /** See {@link cascadeColumns}. */
  #cascadeColumns: readonly RollupColumn[] | undefined;

  constructor(table: ParameterizedViewRelationNode, rollup: PlannedRollupFields) {
    this.table = table;
    const scan = resourceTableSource(table);
    this.parts = 'refused' in scan ? scan : plannedParts(table, scan.table, rollup);
  }

  /**
   * The stored columns of `parts` with each insert re-aggregating the column
   * of a finer rollup, which a cascade stores. Built on the first read.
   */
  cascadeColumns(parts: PlannedRollupParts): readonly RollupColumn[] {
    return (this.#cascadeColumns ??= parts.stored.columns.map((stored) => ({
      ...stored,
      insert: cascadeInsert(this.table.cached, stored),
    })));
  }
}

/** A planned part and the refusals deriving it recorded. */
interface Refused<T> {
  value: T;
  refusals: readonly string[];
}

/** The parts of a {@link PlannedRollup} of a table that a materialized view can read. */
export interface PlannedRollupParts {
  /** The physical table the materialized view reads, which a relation's root may rename. */
  physical: string;
  timestamp: Refused<string | undefined>;
  plans: Refused<ReadonlyMap<string, MeasurePlan>>;
  /** The reason of each measure that cannot be stored, which names the measure. */
  measureRefusals: ReadonlyMap<string, string>;
  /** The declared dimensions over the view table. */
  dimensions: Refused<readonly DeclaredDimension[]>;
  rollupWhere: Refused<QueryExpressionNode | undefined>;
  measured: Refused<MeasuredRows>;
  stored: RollupStoredColumns;
  columnRefusals: readonly string[];
  /** The rollup's `where` and the measure filter, with the name each is reported by. */
  kept: readonly (readonly [part: string, node: QueryExpressionNode])[];
  /** The view table's predicate and {@link kept}, bound, with the name each is reported by. */
  whereParts: Refused<readonly (readonly [part: string, node: QueryExpressionNode])[]>;
  rowWhere: QueryExpressionNode | undefined;
  rowScalars: Refused<readonly ClickHouseRollupRowScalar[]>;
  /** What the materialized view of the table evaluates per inserted row that it cannot evaluate. */
  evaluatedRefusals: readonly string[];
  /** The expansions of the recorded definition over the source table's physical columns. */
  recorded: RecordedParts | { refused: string };
  /** The reads of each measure from the stored columns. */
  reads: ReadonlyMap<string, readonly RollupReadScalar[]>;
}

/** The parts of a recorded definition, each expanded over the source table's physical columns. */
interface RecordedParts {
  timestamp: Refused<QueryExpressionNode>;
  /** The view table's predicate and the kept rows, as conjuncts. */
  where: Refused<readonly QueryExpressionNode[]>;
  /** The definition of each dimension of the table form, by name. */
  dimensions: ReadonlyMap<string, Refused<QueryExpressionNode>>;
  states: Refused<InstalledRollupDefinition['states']>;
  /** The keys of the table form's definition and of its states and row scalars. */
  keys: {
    timestamp: string;
    dimensions: ReadonlyMap<string, string>;
    where: readonly string[];
    states: readonly string[];
    rowScalars: readonly (readonly [name: string, key: string])[];
  };
  /** The function that expands a part over the source table's physical columns. */
  expander: ExpandedTable;
}

function plannedParts(
  table: ParameterizedViewRelationNode,
  physical: string,
  rollup: PlannedRollupFields,
): PlannedRollupParts {
  const timestampRefusals: string[] = [];
  const timestamp =
    table.timestamp === undefined ? undefined : columnName(table.timestamp, clickhouseDialect);
  if (timestamp === undefined) {
    timestampRefusals.push('the table has no timestamp column to bucket by');
  }
  const { plans, refused: measureRefusals } = rollupMeasurePlans(rollup.measures, table);
  const planRefusals = [...measureRefusals.values()].map((reason) => `measure ${reason}`);
  const dimensionRefusals: string[] = [];
  const declared = resolveDimensions(
    table,
    rollup.dimensions,
    undefined,
    undefined,
    dimensionRefusals,
  );
  const whereRefusals: string[] = [];
  const rollupWhere = rollupWhereNode(table.cached, rollup.where, whereRefusals);
  const measuredRefusals: string[] = [];
  const measured = measuredRows(table, plans, declared, rollupWhere, measuredRefusals);
  const columnRefusals: string[] = [];
  const stored = rollupStoredColumns(plans, table, columnRefusals);
  const kept: (readonly [part: string, node: QueryExpressionNode])[] = [
    ...(rollupWhere === undefined ? [] : [["the rollup's where", rollupWhere] as const]),
    ...(measured.where === undefined
      ? []
      : [['the filter of the measures', measured.where] as const]),
  ];
  const wherePartRefusals: string[] = [];
  const whereParts = [
    ...(table.where === undefined ? [] : [["the table's where", table.where] as const]),
    ...kept,
  ].map(([part, node]) => [part, bound(part, node, table, wherePartRefusals)] as const);
  const rowWhere = whereParts
    .map(([, node]) => node)
    .reduce<QueryExpressionNode | undefined>(
      (left, right) => and(table.cached, left, right),
      undefined,
    );
  const dimensions = [...measured.dimensions, ...declared];
  const rowScalarRefusals: string[] = [];
  const rowScalars = reachedRowScalars(
    [
      ...stored.columns.map((column) => column.insert),
      ...dimensions.map((dimension) => dimension.insert),
      ...(rowWhere === undefined ? [] : [rowWhere]),
    ],
    table,
    rowScalarRefusals,
  );
  const evaluatedRefusals = evaluationRefusals(dimensions, rowScalars, stored.columns, whereParts);
  const reads = new Map<string, readonly RollupReadScalar[]>();
  for (const [name, plan] of plans) {
    reads.set(name, plan.read(stored.renames));
  }
  return {
    physical,
    timestamp: { value: timestamp, refusals: timestampRefusals },
    plans: { value: plans, refusals: planRefusals },
    measureRefusals,
    dimensions: { value: declared, refusals: dimensionRefusals },
    rollupWhere: { value: rollupWhere, refusals: whereRefusals },
    measured: { value: measured, refusals: measuredRefusals },
    stored,
    columnRefusals,
    kept,
    whereParts: { value: whereParts, refusals: wherePartRefusals },
    rowWhere,
    rowScalars: { value: rowScalars, refusals: rowScalarRefusals },
    evaluatedRefusals,
    recorded:
      timestamp === undefined
        ? { refused: 'the table has no timestamp column to bucket by' }
        : recordedParts(table, timestamp, dimensions, stored.columns, kept, rowScalars),
    reads,
  };
}

/**
 * Why a materialized view cannot evaluate a part per inserted row: it reads
 * a name the query that reads the table binds, it depends on the inserting
 * session, or it calls a function that can return another value for the
 * same row.
 */
function evaluationRefusals(
  dimensions: readonly DeclaredDimension[],
  rowScalars: readonly ClickHouseRollupRowScalar[],
  columns: readonly RollupColumn[],
  whereParts: readonly (readonly [part: string, node: QueryExpressionNode])[],
): string[] {
  const refusals: string[] = [];
  // Each materialized-view expression runs in the inserting session.
  const scalarTrees = new Map(
    rowScalars.map((scalar) => [scalar.name, expressionTree(scalar.expression)]),
  );
  const evaluated: [part: string, node: QueryExpressionNode, own: string | null][] = [
    ...dimensions.map((dimension): [string, QueryExpressionNode, null] => [
      `dimension ${dimension.name}`,
      dimension.insert,
      null,
    ]),
    ...rowScalars.map((scalar): [string, QueryExpressionNode, string] => [
      `scalar ${scalar.name}`,
      scalar.expression,
      scalar.name,
    ]),
    ...columns.map((stored): [string, QueryExpressionNode, null] => [
      `column ${stored.name}`,
      stored.insert,
      null,
    ]),
    ...whereParts.map(([part, node]): [string, QueryExpressionNode, null] => [part, node, null]),
  ];
  for (const [part, node, own] of evaluated) {
    const read = [...readNames(node)].find((name) => QUERY_BOUND_NAMES.has(name));
    if (read !== undefined) {
      refusals.push(
        `${part} references query-bound name ${read}; materialized views cannot evaluate it`,
      );
      continue;
    }
    // Report only session dependence when it applies to this part.
    // A scalar's tree is in `scalarTrees` already.
    const tree = (own === null ? undefined : scalarTrees.get(own)) ?? expressionTree(node);
    const dependence = sessionDependenceOf(tree, scalarTrees, own, 'a materialized view');
    const found = dependence === undefined ? nondeterministicCallIn(tree) : undefined;
    if (dependence !== undefined) {
      refusals.push(`${part} ${dependence}`);
    } else if (found !== undefined) {
      refusals.push(`${part} calls ${found}, which can return a different value for the same row`);
    }
  }
  return refusals;
}

/**
 * The shape of `declaration` from `planned`, as {@link clickhouseRollupShape}
 * derives it, with its target and stable view named by `names` from the
 * content hash.
 */
function rollupShapeNamed(
  planned: PlannedRollup,
  declaration: RollupDefinition,
  names: (hash: string) => { target: string; stable: string },
): RollupShapeResult {
  const { rollup, source } = declaration;
  const { parts, table } = planned;
  if ('refused' in parts) {
    return { refused: [parts.refused] };
  }
  const refusals: string[] = [];

  const grain = parseRollupGrain(rollup.grain);
  if ('refused' in grain) {
    refusals.push(grain.refused);
  } else if (rollup.finer !== undefined) {
    if (source === undefined) {
      refusals.push(`the source rollup ${rollup.finer} has no shape`);
    } else {
      const cascade = cascadeGrainRefusal(grain.grainMs, source.grainMs);
      if (cascade !== undefined) {
        refusals.push(cascade);
      }
    }
  }

  const retention = rollup.retention === undefined ? undefined : parseRetention(rollup.retention);
  if (retention !== undefined && 'refused' in retention) {
    refusals.push(retention.refused);
  }

  const timestamp = parts.timestamp.value;
  refusals.push(...parts.timestamp.refusals, ...parts.plans.refusals);
  const plans = parts.plans.value;
  const cascade = source !== undefined && rollup.finer !== undefined ? source : undefined;
  const declared =
    cascade === undefined
      ? parts.dimensions.value
      : resolveDimensions(table, rollup.dimensions, cascade, rollup.finer, refusals);
  if (cascade === undefined) {
    refusals.push(...parts.dimensions.refusals);
  }
  refusals.push(...parts.rollupWhere.refusals);
  const measured =
    cascade === undefined
      ? parts.measured.value
      : {
          // The finer variant keeps the measured rows and stores the filter dimensions.
          where: undefined,
          dimensions: cascade.dimensions
            .filter(({ name }) => name.startsWith(FILTER_DIMENSION))
            .map(({ name, expression }) => ({ name, expression, insert: q.uncached.ident(name) })),
        };
  if (cascade === undefined) {
    refusals.push(...parts.measured.refusals);
  }
  const dimensions = [...measured.dimensions, ...declared];
  const dimensionNames = new Set(dimensions.map((dimension) => dimension.name));

  // A series part is a dimension only as a plain column name.
  const seriesParts = table.timeseries?.identity ?? [];
  const identityNames = seriesParts.map((part) => columnName(part, clickhouseDialect));
  const start = table.timeseries?.accumulationStart;
  const startName = start === undefined ? undefined : columnName(start, clickhouseDialect);
  for (const [name, plan] of plans) {
    if (
      plan.requires.series &&
      !identityNames.every((part) => part !== undefined && dimensionNames.has(part))
    ) {
      refusals.push(
        `measure ${name} folds per series and needs the identity (${seriesParts.map((part) => expressionText(part, clickhouseDialect)).join(', ')}) among the dimensions`,
      );
    }
    if (plan.requires.epoch && (startName === undefined || !dimensionNames.has(startName))) {
      refusals.push(
        `measure ${name} differences a cumulative value and needs the accumulation start ${start === undefined ? '' : expressionText(start, clickhouseDialect)} among the dimensions`,
      );
    }
    for (const approximated of plan.approximated) {
      const stored = plan.measure.leaves.find((leaf) => leaf.function === approximated);
      refusals.push(`measure ${name}: ${approximated} over a ${stored?.state ?? 'sketch'} state`);
    }
    for (const stored of plan.columns) {
      if (dimensionNames.has(stored.name) || stored.name === ROLLUP_BUCKET) {
        refusals.push(`measure ${name} stores ${stored.name}, which a dimension already names`);
      }
    }
  }
  refusals.push(...parts.columnRefusals);

  let columns: readonly RollupColumn[] = parts.stored.columns;
  let rowWhere: QueryExpressionNode | undefined;
  let rowScalars: readonly ClickHouseRollupRowScalar[] = [];
  let shapeSource: ClickHouseRollupSource | undefined;
  if (cascade !== undefined) {
    // The finer variant applied the rollup's `where` to the rows it stores.
    for (const [name, plan] of plans) {
      const stored = cascade.measures.get(name);
      if (stored === undefined || stored.definition !== plan.measure.definition) {
        refusals.push(`measure ${name} is not stored by the source rollup ${rollup.finer}`);
      }
    }
    columns = planned.cascadeColumns(parts);
    shapeSource = { rollup: { target: cascade.target, grainMs: cascade.grainMs } };
    refusals.push(...evaluationRefusals(dimensions, [], columns, []));
  } else {
    refusals.push(...parts.whereParts.refusals);
    rowWhere = parts.rowWhere;
    shapeSource =
      timestamp === undefined ? undefined : { table: { name: parts.physical, timestamp } };
    rowScalars = parts.rowScalars.value;
    refusals.push(...parts.rowScalars.refusals);
    refusals.push(...parts.evaluatedRefusals);
  }

  const recorded = recordedDefinition(parts.recorded, dimensions, cascade);
  // A part with an unbound placeholder is already refused where it is produced.
  if (recorded !== undefined && 'refused' in recorded && refusals.length === 0) {
    refusals.push(recorded.refused);
  }

  if (
    refusals.length > 0 ||
    'refused' in grain ||
    shapeSource === undefined ||
    recorded === undefined ||
    'refused' in recorded
  ) {
    return { refused: refusals };
  }
  const { definition, keys } = recorded;

  const hash = bytesToHex(
    sha256(
      new TextEncoder().encode(
        stringify({
          version: 2,
          source: 'table' in shapeSource ? shapeSource.table : { rollup: cascade!.hash },
          grain: grain.grainMs,
          timestamp: keys.timestamp,
          dimensions: definition.dimensions.map((dimension) => [
            dimension.name,
            keys.dimensions.get(dimension.name)!,
          ]),
          where: keys.where,
          rowScalars: keys.rowScalars,
          states: definition.states.map((state, index) => [
            state.name,
            keys.states[index]!,
            state.merge,
          ]),
        }),
      ),
    ),
  );
  const { target, stable } = names(hash);

  const measures = new Map<string, RollupMeasure>();
  for (const [name, plan] of plans) {
    measures.set(name, plan.measure);
  }
  return {
    shape: {
      hash,
      grain: grain.grain,
      grainMs: grain.grainMs,
      bucket: ROLLUP_BUCKET,
      timestamp: definition.timestamp,
      dimensions: dimensions.map((dimension, index) => ({
        ...dimension,
        definition: definition.dimensions[index]!.definition,
      })),
      where: definition.where,
      measures,
      name: declaration.name,
      target,
      materializedView: `${target}_mv`,
      stable,
      source: shapeSource,
      rowWhere,
      rowScalars,
      columns,
      reads: parts.reads,
      timeseries:
        table.timeseries !== undefined &&
        identityNames.every((part) => part !== undefined && dimensionNames.has(part))
          ? table.timeseries
          : undefined,
      retention: retention !== undefined && !('refused' in retention) ? retention : undefined,
      definition,
      keys: { timestamp: keys.timestamp, dimensions: keys.dimensions, where: keys.where },
    },
  };
}

/**
 * The parts of the recorded definition of the table form of a rollup, each
 * expanded over the source table's physical columns the way the materialized
 * view evaluates it, with the keys the hash reads, or why the view table does
 * not compile.
 */
function recordedParts(
  table: ParameterizedViewRelationNode,
  timestamp: string,
  dimensions: readonly DeclaredDimension[],
  columns: readonly RollupColumn[],
  kept: readonly (readonly [part: string, node: QueryExpressionNode])[],
  rowScalars: readonly ClickHouseRollupRowScalar[],
): RecordedParts | { refused: string } {
  const declared = declaredTableKeys(table);
  if ('refused' in declared) {
    return { refused: `the view table does not compile: ${declared.refused}` };
  }
  const { spec } = declared;
  // The keys bind the table's route values, as the rollup's expressions do,
  // so the definition belongs to one set of values.
  const expand = (part: string, node: QueryExpressionNode) => expandedPart(declared, part, node);
  const whereRefusals: string[] = [];
  const where = [
    ...(spec.where === undefined ? [] : [expand("the table's where", spec.where)]),
    ...kept.map(([part, node]) => expand(part, node)),
  ].flatMap((expanded) => {
    whereRefusals.push(...expanded.refusals);
    return conjunctsOf(expanded.value);
  });
  const stateRefusals: string[] = [];
  const states = columns.map((stored) => {
    const expanded = expand(`column ${stored.name}`, stored.rowState);
    stateRefusals.push(...expanded.refusals);
    return { name: stored.name, definition: expanded.value, merge: mergeEncoding(stored.merge) };
  });
  const recordedDimensions = new Map(
    dimensions.map((dimension) => [
      dimension.name,
      expand(`dimension ${dimension.name}`, dimension.expression),
    ]),
  );
  const time = expand('the timestamp', q.uncached.ident(timestamp));
  const key = (node: QueryExpressionNode) => definitionKey(node, clickhouseDialect);
  return {
    timestamp: time,
    where: { value: where, refusals: whereRefusals },
    dimensions: recordedDimensions,
    states: { value: states, refusals: stateRefusals },
    keys: {
      timestamp: key(time.value),
      dimensions: new Map(
        [...recordedDimensions].map(([name, expanded]) => [name, key(expanded.value)]),
      ),
      where: where.map(key),
      states: states.map((state) => key(state.definition)),
      rowScalars: rowScalars.map((scalar) => [scalar.name, key(scalar.expression)] as const),
    },
    expander: declared,
  };
}

/** `node` expanded over the source table's physical columns, or `node` with the reason it does not expand. */
function expandedPart(
  declared: ExpandedTable,
  part: string,
  node: QueryExpressionNode,
): Refused<QueryExpressionNode> {
  const expanded = declared.keys.expand(node);
  return 'refused' in expanded
    ? {
        value: node,
        refusals: [`${part} does not expand over the source table's columns: ${expanded.refused}`],
      }
    : { value: expanded.expression, refusals: [] };
}

/** A recorded definition and the keys of its parts that the hash reads. */
interface RecordedDefinition {
  definition: InstalledRollupDefinition;
  keys: RollupDefinitionKeys & {
    states: readonly string[];
    rowScalars: readonly (readonly [name: string, key: string])[];
  };
}

/**
 * What the rollup with `dimensions` stores, from the table form's `recorded`
 * parts, or the first part that does not expand. A cascade records the
 * dimensions and rows of `cascade`, its source.
 */
function recordedDefinition(
  recorded: RecordedParts | { refused: string },
  dimensions: readonly DeclaredDimension[],
  cascade: ClickHouseRollupShape | undefined,
): RecordedDefinition | { refused: string } {
  if ('refused' in recorded) {
    return recorded;
  }
  const refusals: string[] = [...recorded.timestamp.refusals];
  if (cascade === undefined) {
    refusals.push(...recorded.where.refusals);
  }
  const keys = new Map<string, string>();
  const recordedDimensions = dimensions.map((dimension) => {
    const inherited = cascade?.definition.dimensions.find(({ name }) => name === dimension.name);
    const inheritedKey = cascade?.keys.dimensions.get(dimension.name);
    if (inherited !== undefined && inheritedKey !== undefined) {
      keys.set(dimension.name, inheritedKey);
      return { name: dimension.name, definition: inherited.definition };
    }
    const expanded =
      recorded.dimensions.get(dimension.name) ??
      expandedPart(recorded.expander, `dimension ${dimension.name}`, dimension.expression);
    refusals.push(...expanded.refusals);
    keys.set(
      dimension.name,
      recorded.keys.dimensions.get(dimension.name) ??
        definitionKey(expanded.value, clickhouseDialect),
    );
    return { name: dimension.name, definition: expanded.value };
  });
  refusals.push(...recorded.states.refusals);
  const [refused] = refusals;
  if (refused !== undefined) {
    return { refused };
  }
  return {
    definition: {
      timestamp: recorded.timestamp.value,
      dimensions: recordedDimensions,
      where: cascade === undefined ? recorded.where.value : [...cascade.definition.where],
      states: recorded.states.value,
    },
    keys: {
      timestamp: recorded.keys.timestamp,
      dimensions: keys,
      where: cascade === undefined ? recorded.keys.where : cascade.keys.where,
      states: recorded.keys.states,
      rowScalars: cascade === undefined ? recorded.keys.rowScalars : [],
    },
  };
}

/** The target columns of a rollup's measure plans and the column that holds each planned column's state. */
export interface RollupStoredColumns {
  /** One column per distinct stored state, in name order. */
  columns: RollupColumn[];
  /** Each planned column that another column of the same state replaces, mapped to that column. */
  renames: Map<string, string>;
}

/**
 * Returns the stored columns of `plans`, with the values of `table` bound in
 * each insert, recording a refusal for an insert that still reads a
 * placeholder. Columns with the same structural key of their insert and the
 * same merge share one column, the first in name order.
 */
function rollupStoredColumns(
  plans: ReadonlyMap<string, MeasurePlan>,
  table: ParameterizedViewRelationNode,
  refusals: string[],
): RollupStoredColumns {
  return sharedColumns(
    [...plans.values()]
      .flatMap((plan) => plan.columns)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((stored) => ({
        ...stored,
        insert: bound(`column ${stored.name}`, stored.insert, table, refusals),
      })),
  );
}

/**
 * Returns one column per distinct stored state, keyed by the structural key of
 * its insert and its merge, under the first name in `columns` order, and the
 * renames from each dropped column to the column that stores its state.
 */
function sharedColumns(columns: readonly RollupColumn[]): RollupStoredColumns {
  const kept = new Map<string, RollupColumn>();
  const renames = new Map<string, string>();
  for (const stored of columns) {
    const key = `${mergeEncoding(stored.merge)}\u0000${structuralKey(stored.insert)}`;
    const first = kept.get(key);
    if (first === undefined) {
      kept.set(key, stored);
    } else {
      renames.set(stored.name, first.name);
    }
  }
  return { columns: [...kept.values()], renames };
}

/** What a rollup derives from the filters of its measures. */
interface MeasuredRows {
  /**
   * The rows at least one stored aggregate reads, or `undefined` when a stored
   * aggregate reads every row or the rollup's filters already keep those rows.
   */
  where: QueryExpressionNode | undefined;
  /**
   * A dimension per condition of a measure's filter that neither the declared
   * dimensions compute nor the rollup's filters fix, in name order.
   */
  dimensions: DeclaredDimension[];
  /** The conditions of the measures' filters that the declared dimensions compute. */
  computed: ComputedCondition[];
}

/**
 * A condition of a measure's filter, bound to the host route, and the
 * expression over the declared dimensions' names that computes it: each part
 * whose definition key is that of a declared dimension reads the dimension.
 */
export interface ComputedCondition {
  condition: QueryExpressionNode;
  expression: QueryExpressionNode;
}

const NO_MEASURED_ROWS: MeasuredRows = { where: undefined, dimensions: [], computed: [] };

/**
 * Derives the rows the measures of `plans` read and the dimensions a grouped
 * query needs to apply a measure's filter. A raw grouped query over a measure
 * narrows its scan to the measure's filter, so it returns no group for other
 * rows; the read of the rollup applies the same conditions to stored columns.
 */
function measuredRows(
  table: ParameterizedViewRelationNode,
  plans: ReadonlyMap<string, MeasurePlan>,
  declared: readonly DeclaredDimension[],
  rollupWhere: QueryExpressionNode | undefined,
  refusals: string[],
): MeasuredRows {
  const tableKeys = declaredTableKeys(table);
  if ('refused' in tableKeys) {
    return NO_MEASURED_ROWS;
  }
  const { spec, keys } = tableKeys;
  const keyOf = (node: QueryExpressionNode): string | undefined => {
    const expanded = keys.expand(node);
    return 'refused' in expanded ? undefined : keys.formKey(expanded.expression);
  };
  const names = new Set([...plans.values()].flatMap((plan) => plan.measure.names));
  const aggregates = [...spec.aggregates.keys()].filter((name) => names.has(name));
  const scope = (keep: ReadonlySet<string>): QueryExpressionNode | undefined =>
    tableScopeUnion(spec, undefined, keep, [], true, clickhouseDialect, table.cached);

  const fixed = new Set<string>();
  for (const conjunct of [...conjunctsOf(spec.where), ...conjunctsOf(rollupWhere)]) {
    const key = keyOf(conjunct);
    if (key !== undefined) {
      fixed.add(key);
    }
  }
  // Keep all rows when any stored measure reads rows outside an aggregate filter.
  const filtered = [...plans.values()].every(
    (plan) =>
      plan.columns.length === 0 || plan.measure.names.some((name) => spec.aggregates.has(name)),
  );
  const union = filtered && aggregates.length > 0 ? scope(names) : undefined;
  const unionKeys = conjunctsOf(union).map(keyOf);
  const where = unionKeys.every((key) => key !== undefined && fixed.has(key)) ? undefined : union;
  for (const key of unionKeys) {
    if (where !== undefined && key !== undefined) {
      fixed.add(key);
    }
  }

  const stored = new Map<string, string>();
  for (const dimension of declared) {
    const key = keyOf(dimension.expression);
    if (key !== undefined && !stored.has(key)) {
      stored.set(key, dimension.name);
    }
  }
  const rest = [...names].filter((name) => !spec.aggregates.has(name));
  const dimensions = new Map<string, DeclaredDimension>();
  const computed = new Map<string, ComputedCondition>();
  for (const aggregate of aggregates) {
    for (const condition of conditionsOf(scope(new Set([aggregate, ...rest])))) {
      const expanded = keys.expand(condition);
      if ('refused' in expanded) {
        continue;
      }
      const definition = keys.formKey(expanded.expression);
      if (fixed.has(definition)) {
        continue;
      }
      const expression = computedFrom(expanded.expression, stored, table.cached);
      if (expression !== undefined) {
        // A condition that reads a placeholder without a value is left to the raw rows.
        const unbound: string[] = [];
        const node = bound('', condition, table, unbound);
        if (unbound.length === 0) {
          computed.set(NodeRead.of(node).structuralKey, { condition: node, expression });
        }
        continue;
      }
      const node = bound(`the filter of ${aggregate}`, condition, table, refusals);
      const name = `${FILTER_DIMENSION}${bytesToHex(sha256(new TextEncoder().encode(definition))).slice(0, 8)}`;
      dimensions.set(name, { name, expression: node, insert: node });
    }
  }
  return {
    where,
    dimensions: [...dimensions.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
    computed: [...computed.values()],
  };
}

/** Splits a filter into its `AND` and `OR` conditions. */
function conditionsOf(filter: QueryExpressionNode | undefined): QueryExpressionNode[] {
  return filter === undefined
    ? []
    : disjunctsOf(filter).flatMap((disjunct) =>
        conjunctsOf(disjunct).flatMap((conjunct) =>
          disjunctsOf(conjunct).length > 1 ? conditionsOf(conjunct) : [conjunct],
        ),
      );
}

/**
 * `expression` with each part whose definition key is in `stored` replaced by
 * the dimension of that key, or `undefined` when a column or text outside
 * those parts remains. Literals stay as they are.
 */
function computedFrom(
  expression: QueryExpressionNode,
  stored: ReadonlyMap<string, string>,
  build: QueryBuilder,
): QueryExpressionNode | undefined {
  let reads = true;
  const rewritten = rewriteExpression(expression, (node) => {
    const seen = NodeRead.of(node).view();
    if (seen.kind === 'literal' || seen.kind === 'interval_literal') {
      return node;
    }
    const dimension = stored.get(definitionKey(node, clickhouseDialect));
    if (dimension !== undefined) {
      return build.ident(dimension);
    }
    if (seen.kind === 'identifier' || seen.kind === 'syntax') {
      reads = false;
      return node;
    }
    return undefined;
  });
  return reads ? rewritten : undefined;
}

/** Parses the rollup's `where` expression with `build`, the builders of the rollup's view table. */
function rollupWhereNode(
  build: QueryBuilder,
  where: string | undefined,
  refusals: string[],
): QueryExpressionNode | undefined {
  if (where === undefined) {
    return undefined;
  }
  const node = clickhouseDialect.parseExpressionOrRaw(build, where);
  if (node.kind === 'syntax') {
    refusals.push(`the rollup's where is not an expression: ${where}`);
    return undefined;
  }
  return node;
}

function parseRetention(retention: string): TimeInterval | { refused: string } {
  try {
    const interval = workflowDurationInterval(retention);
    return interval.unit === 'milliseconds'
      ? { refused: `retention "${retention}" is shorter than a second` }
      : interval;
  } catch {
    return { refused: `retention "${retention}" is not a duration such as "400d"` };
  }
}

function safePart(part: string): string {
  return part.replace(/[^A-Za-z0-9_]/g, '_');
}

/**
 * The dimensions `names` over `table`, or, for a cascade, as the columns of
 * `source`, the shape of the finer variant `finer`.
 */
function resolveDimensions(
  table: ParameterizedViewRelationNode,
  names: readonly string[],
  source: ClickHouseRollupShape | undefined,
  finer: string | undefined,
  refusals: string[],
): DeclaredDimension[] {
  const timestamp =
    table.timestamp === undefined ? undefined : columnName(table.timestamp, clickhouseDialect);
  const seen = new Set<string>();
  const dimensions: DeclaredDimension[] = [];
  for (const name of names) {
    if (seen.has(name)) {
      refusals.push(`dimension ${name} is listed twice`);
      continue;
    }
    seen.add(name);
    if (name === ROLLUP_BUCKET || name === timestamp) {
      refusals.push(`dimension ${name} names the bucket; the rollup buckets by its grain`);
      continue;
    }
    if (source !== undefined) {
      const inherited = source.dimensions.find((dimension) => dimension.name === name);
      if (inherited === undefined) {
        refusals.push(`dimension ${name} is not a dimension of the source rollup ${finer}`);
        continue;
      }
      dimensions.push({ name, expression: inherited.expression, insert: q.uncached.ident(name) });
      continue;
    }
    if (!IDENTIFIER.test(name)) {
      refusals.push(`dimension ${name} is neither a physical column nor a scalar name`);
      continue;
    }
    const parsed = table.cached.syntax.expression(name).parse(clickhouseDialect.context);
    if (NodeRead.of(parsed).view().kind === 'syntax') {
      refusals.push(`dimension ${name} is not an expression`);
      continue;
    }
    const expression = bound(`dimension ${name}`, parsed, table, refusals);
    dimensions.push({ name, expression, insert: expression });
  }
  return dimensions;
}

/** Whether the rollup query selects the dimension as the column of the dimension's own name. */
export function selectsColumn(dimension: DeclaredDimension): boolean {
  const insert = NodeRead.of(dimension.insert).view();
  return insert.is('identifier') && insert.node.body === dimension.name;
}

/** The plans of a rollup's measures, and the reason each measure that cannot be stored is refused. */
export interface RollupMeasurePlans {
  /** The plans of the named measures and of the scalars they depend on, in planning order. */
  plans: Map<string, MeasurePlan>;
  /** The reason of each refused name, which names the measure. */
  refused: Map<string, string>;
}

/** The plans of `names` and of every scalar they depend on, in breadth-first order over `table`. */
export function rollupMeasurePlans(
  names: readonly string[],
  table: ParameterizedViewRelationNode,
): RollupMeasurePlans {
  const plans = new Map<string, MeasurePlan>();
  const refused = new Map<string, string>();
  const pending = [...names];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const name = pending.shift()!;
    if (visited.has(name)) {
      continue;
    }
    visited.add(name);
    const planned = planRollupMeasure(table.cached, name, table);
    if ('refused' in planned) {
      refused.set(name, planned.refused);
      continue;
    }
    plans.set(name, planned.plan);
    pending.push(...planned.plan.dependencies);
  }
  return { plans, refused };
}

/**
 * `node` with the values of `table` bound as literals, recording a refusal for
 * `part` when it still reads a placeholder, which has no value.
 */
function bound(
  part: string,
  node: QueryExpressionNode,
  table: ParameterizedViewRelationNode,
  refusals: string[],
): QueryExpressionNode {
  const result = table.bind(node);
  const left = result
    .freePlaceholders(clickhouseDialect)
    .map(({ name, type }) => clickhouseDialect.formatPlaceholder(name, type));
  if (left.length > 0) {
    refusals.push(`${part} reads ${left.join(', ')}, which the view binds no value for`);
  }
  return result;
}

/** The expression that re-aggregates a stored column of a finer rollup. */
function cascadeInsert(build: QueryBuilder, stored: RollupColumn): QueryExpressionNode {
  const { merge } = stored;
  const column = ident(stored.name);
  if ('simple' in merge) {
    return expressionNode(build, call(`${merge.simple}SimpleState`, [column]));
  }
  if ('uniqCombined' in merge) {
    return expressionNode(build, call('uniqCombinedMergeState', [column]));
  }
  if ('state' in merge) {
    return expressionNode(build, call(`${merge.state.function}MergeState`, [column]));
  }
  return expressionNode(
    build,
    call('quantileDDMergeState', [column], [number(merge.quantileDD.accuracy)]),
  );
}

/** The names `node` reads outside its subqueries, each qualified path by its joined form. */
export function readNames(node: QueryExpressionNode): ReadonlySet<string> {
  return referencedNames(
    levelReferences(node, clickhouseDialect.context),
    clickhouseDialect.context,
    OWN_NAMES,
  ).names;
}

/** A row scalar's expression, or `undefined` for a measure. */
function scalarExpression(
  name: string,
  scalar: ViewScalarNode,
  table: ParameterizedViewRelationNode,
  refusals: string[],
): QueryExpressionNode | undefined {
  if (scalar instanceof ViewMeasureScalarNode) {
    return undefined;
  }
  const expression =
    typeof scalar.expression === 'string'
      ? table.cached.syntax.expression(scalar.expression)
      : scalar.expression;
  return bound(`scalar ${name}`, expression, table, refusals);
}

/**
 * The row scalars of `table` that `nodes` read, directly or through each
 * other, in dependency order. A scalar that aggregates or evaluates a window
 * cannot be computed per inserted row, and is refused.
 */
function reachedRowScalars(
  nodes: readonly QueryExpressionNode[],
  table: ParameterizedViewRelationNode,
  refusals: string[],
): ClickHouseRollupRowScalar[] {
  const ordered: ClickHouseRollupRowScalar[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string): void => {
    const scalar = table.scalars.get(name);
    if (scalar === undefined || state.has(name)) {
      return;
    }
    state.set(name, 'visiting');
    const expression = scalarExpression(name, scalar, table, refusals);
    if (expression === undefined) {
      refusals.push(`${name} is a measure, which a stored column cannot read per row`);
      return;
    }
    const facts = expressionFacts(expression, clickhouseDialect.context);
    if (facts.aggregate || facts.window || NodeRead.of(expression).view().kind === 'syntax') {
      refusals.push(
        `${name} aggregates or evaluates a window, which a stored column cannot read per row`,
      );
      return;
    }
    for (const reference of readNames(expression)) {
      visit(reference);
    }
    state.set(name, 'done');
    ordered.push({ name, expression });
  };
  for (const node of nodes) {
    for (const name of readNames(node)) {
      visit(name);
    }
  }
  return ordered;
}
