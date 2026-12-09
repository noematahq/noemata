import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { NOEMATA_TABLE_PREFIX } from '@noemata/app-config/config/db/db_config.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  DeclaredResource,
  NamedRollupVariant,
  RollupField,
  RollupVariantResource,
} from '@noemata/db/resources/db_resource.ts';
import {
  namedRollupVariant,
  rollupFieldNames,
  withRollupScalars,
} from '@noemata/frames/shared/db/resources/rollup_fields.ts';
import { DEPLOYMENT_NAME } from '@noemata/frames/shared/db/frame_runtime.ts';
import { oldestKeptBucket } from '@noemata/frames/shared/db/resources/rollup_grain.ts';
import type { ResourceContext } from '@noemata/frames/shared/db/resources/resource_driver.ts';
import type {
  InstalledResources,
  InstalledRollup,
  InstalledRollupDefinition,
} from '@noemata/db/resources/installed_resources.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { ViewExpressionScalarNode } from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { ResourceTable } from '@noemata/frames/shared/db/resources/resolve_resource_table.ts';
import { splitVariantName } from '@noemata/frames/shared/db/resources/declared_resources.ts';
import {
  drainStep,
  resourceDrain,
  type ResourceBackfill,
  type ResourceCutover,
  type ResourceCutoverDiscard,
  type ResourceLedgerChanges,
  type ResourceChange,
  type ResourceChangeKind,
  type ResourceStatement,
  type ResourceStep,
} from '../resources/resource_steps.ts';
import {
  describeLedgerChange,
  type LedgerChange,
  type LedgerRollup,
  type LedgerDefinition,
  type LedgerShape,
} from '../resources/resource_ledger.ts';
import type { ClickHouseResourcePlanContext } from '../clickhouse_resource_plan.ts';
import { resourceComment } from '../resources/resource_comment.ts';
import {
  dropStatement,
  renderCascadeBackfill,
  renderRollupBackfill,
  renderRollupBackfillDays,
  renderRollupMaterializedView,
  renderRollupProbe,
  renderRollupComment,
  renderRollupRetention,
  renderRollupStableView,
  renderRollupTarget,
} from './rollup_ddl.ts';
import {
  type ClickHouseRollupShape,
  PlannedRollup,
  type PlannedRollupFields,
  type RollupShapeResult,
  variantRollupShape,
} from './rollup_shape.ts';
import { leafName } from './stable_views.ts';

const SECOND_MS = 1_000;
const DAY_MS = 86_400_000;

/** Minimum delay between materialized view creation and its cutover. */
const ROLLUP_CUTOVER_LEAD_MS = 30_000;

/** Backfill chunk width, matching the target's daily partition. */
const ROLLUP_BACKFILL_CHUNK_MS = DAY_MS;

/**
 * Builds the name suffix from the entry key, variant key, and the first six
 * hexadecimal characters of the resources file path's SHA-256.
 */
export function rollupPhysicalName(path: string, key: string): string {
  const pathHash = bytesToHex(sha256(new TextEncoder().encode(path))).slice(0, 6);
  return `${key.replace('/', '_')}_${pathHash}`;
}

/** The file path and key of a declaration named `<path>#<key>`. */
function splitName(name: string): { path: string; key: string } {
  const hash = name.lastIndexOf('#');
  return hash === -1
    ? { path: '', key: name }
    : { path: name.slice(0, hash), key: name.slice(hash + 1) };
}

/**
 * The rollup shape and, for a cascade, the view-table shape used to backfill
 * rows outside the finer variant's covered range.
 */
export type DerivedRollupShape =
  | { shape: ClickHouseRollupShape; tableShape: ClickHouseRollupShape | null }
  | { refused: readonly string[] };

/**
 * Returns each declared rollup's shape or refusal reason. Qualifies its
 * target, materialized view, and stable view with `deployment`. `null` leaves
 * the object names unqualified.
 */
export function clickhouseRollupShapes(
  context: ResourceContext,
  deployment: string | null,
): ReadonlyMap<string, DerivedRollupShape> {
  const { shapes, shapeOf } = shapeDerivation(context, deployment);
  for (const [name, declaration] of context.declarations) {
    if ('rollup' in declaration.resource) {
      shapeOf(name);
    }
  }
  return shapes;
}

/**
 * Returns the shape or refusal reason of the rollup declared as `name`, as
 * {@link clickhouseRollupShapes} returns it, or `undefined` when `name`
 * declares no rollup. Derives only the shapes of `name` and of the finer
 * variants it builds from.
 */
export function derivedRollupShape(
  context: ResourceContext,
  name: string,
  deployment: string | null,
): DerivedRollupShape | undefined {
  const declaration = context.declarations.get(name);
  if (declaration === undefined || !('rollup' in declaration.resource)) {
    return undefined;
  }
  return shapeDerivation(context, deployment).shapeOf(name);
}

/**
 * The shapes derived over `context` so far and the function that derives the
 * shape of one rollup, with the finer variants it builds from, on first use.
 */
function shapeDerivation(
  context: ResourceContext,
  deployment: string | null,
): {
  shapes: ReadonlyMap<string, DerivedRollupShape>;
  shapeOf: (name: string) => DerivedRollupShape;
} {
  const shapes = new Map<string, DerivedRollupShape>();
  // The variants of one entry share the parts that their grain, retention and finer variant leave unchanged.
  const planned = new Map<string, PlannedRollup>();
  const plannedOf = (name: string, table: ResourceTable, rollup: RollupVariantResource) => {
    const { dimensions, measures, where } = rollup;
    const entry = stringify([splitVariantName(name).entry, dimensions, measures, where ?? null]);
    let known = planned.get(entry);
    if (known === undefined) {
      known = plannedRollup(table.table, rollup, context.deployment);
      planned.set(entry, known);
    }
    return known;
  };
  const visiting = new Set<string>();
  const shapeOf = (name: string): DerivedRollupShape => {
    const known = shapes.get(name);
    if (known !== undefined) {
      return known;
    }
    if (visiting.has(name)) {
      return { refused: [`the rollups build from each other in a cycle through ${name}`] };
    }
    visiting.add(name);
    const result = deriveShape(name, context, deployment, shapeOf, plannedOf);
    visiting.delete(name);
    shapes.set(name, result);
    return result;
  };
  return { shapes, shapeOf };
}

function deriveShape(
  name: string,
  context: ResourceContext,
  deployment: string | null,
  shapeOf: (name: string) => DerivedRollupShape,
  plannedOf: (name: string, table: ResourceTable, rollup: RollupVariantResource) => PlannedRollup,
): DerivedRollupShape {
  const declaration = context.declarations.get(name);
  if (declaration === undefined || !('rollup' in declaration.resource)) {
    return { refused: [`${name} is not a rollup resource`] };
  }
  const table = context.tables.get(declaration.table);
  if (table === undefined) {
    return { refused: [`the view table ${declaration.table} does not resolve`] };
  }
  const { path, key } = splitName(name);
  const local = (ref: string): string => (ref.startsWith(`${path}#`) ? splitName(ref).key : ref);
  const planned = plannedOf(name, table, declaration.resource.rollup);
  const { finer, ...rollup } = namedRollupVariant(declaration.resource.rollup);
  let source: { name: string; shape: ClickHouseRollupShape } | undefined;
  if (finer !== undefined) {
    const finerShape = shapeOf(finer);
    if ('refused' in finerShape) {
      return {
        refused: [`the finer variant ${local(finer)} is refused: ${finerShape.refused.join('; ')}`],
      };
    }
    source = { name: local(finer), shape: finerShape.shape };
  }
  const result = rollupVariantShape(planned, path, key, rollup, source);
  if ('refused' in result) {
    return result;
  }
  const shape = qualifiedRollupShape(result.shape, deployment);
  if (finer === undefined) {
    return { shape, tableShape: null };
  }
  // A cascade backfills the days its finer variant does not hold from the view table.
  const fromTable = rollupVariantShape(planned, path, key, rollup, undefined);
  return {
    shape,
    tableShape:
      'refused' in fromTable
        ? null
        : {
            ...qualifiedRollupShape(fromTable.shape, deployment),
            target: shape.target,
            materializedView: shape.materializedView,
          },
  };
}

/**
 * The view table that the shapes of a rollup's variants plan over: `table`
 * with the scalars the rollup defines under `as`, and `_deployment_name` as
 * the string `deployment`, which the materialized view stores as a literal.
 */
export function rollupBinding(
  table: ParameterizedViewRelationNode,
  rollup: { dimensions: readonly RollupField[]; measures: readonly RollupField[] },
  deployment: string,
): ParameterizedViewRelationNode {
  return withRollupScalars(table, rollup).extend(
    new Map([
      [
        DEPLOYMENT_NAME,
        new ViewExpressionScalarNode(
          { title: 'Deployment', expression: q.uncached.string(deployment) },
          clickhouseDialect,
        ),
      ],
    ]),
  );
}

/**
 * The parts that the shapes of the variants of a rollup share, planned over
 * {@link rollupBinding} of `table`, `rollup` and `deployment`. The variants
 * of one entry have the same dimensions, measures and `where`, so one planned
 * rollup serves each of them.
 */
function plannedRollup(
  table: ParameterizedViewRelationNode,
  rollup: Pick<RollupVariantResource, 'dimensions' | 'measures' | 'where'>,
  deployment: string,
): PlannedRollup {
  return new PlannedRollup(rollupBinding(table, rollup, deployment), plannedRollupFields(rollup));
}

/** The dimensions and measures of `rollup` as field names, with its `where`. */
export function plannedRollupFields(
  rollup: Pick<RollupVariantResource, 'dimensions' | 'measures' | 'where'>,
): PlannedRollupFields {
  return {
    dimensions: rollupFieldNames(rollup.dimensions),
    measures: rollupFieldNames(rollup.measures),
    ...(rollup.where === undefined ? {} : { where: rollup.where }),
  };
}

/**
 * The shape of the variant `key` (`<entry>/<variant>`) of the rollup that the
 * resources file `path` declares, from `planned` (see {@link plannedRollup}),
 * with object names that no deployment qualifies. A cascade reads `finer`:
 * the shape of its finer variant, under that variant's key.
 */
export function rollupVariantShape(
  planned: PlannedRollup,
  path: string,
  key: string,
  rollup: Omit<NamedRollupVariant, 'finer'>,
  finer: { name: string; shape: ClickHouseRollupShape } | undefined,
): RollupShapeResult {
  return variantRollupShape(planned, {
    namespace: NOEMATA_TABLE_PREFIX,
    name: rollupPhysicalName(path, key),
    rollup: finer === undefined ? rollup : { ...rollup, finer: finer.name },
    table: planned.table,
    ...(finer === undefined ? {} : { source: finer.shape }),
  });
}

/**
 * `shape` with its target, materialized view and stable view in the database
 * `deployment`; `null` keeps the names unqualified.
 */
export function qualifiedRollupShape(
  shape: ClickHouseRollupShape,
  deployment: string | null,
): ClickHouseRollupShape {
  return deployment === null
    ? shape
    : {
        ...shape,
        target: `${deployment}.${shape.target}`,
        materializedView: `${deployment}.${shape.materializedView}`,
        stable: `${deployment}.${shape.stable}`,
      };
}

/** Rollup installation steps grouped by execution phase, and the rollups they change. */
export interface RollupPlanSteps {
  metadata: ResourceStep[];
  backfills: ResourceStep[];
  swaps: ResourceStep[];
  changes: ResourceChange[];
}

/** The change a plan makes to a rollup in each installed state when it has steps. */
const ROLLUP_CHANGE: Record<InstalledState, ResourceChangeKind> = {
  absent: 'create',
  creating: 'resume',
  backfilling: 'resume',
  retired: 'reinstate',
  ready: 'update',
};

/**
 * Returns install steps for declared rollups, ordered by cascade dependency.
 */
export function planClickHouseRollups(
  table: string,
  declared: readonly DeclaredResource[],
  installed: InstalledResources,
  context: ClickHouseResourcePlanContext,
): RollupPlanSteps {
  const shapes = clickhouseRollupShapes(context, context.deployment);
  const steps: RollupPlanSteps = { metadata: [], backfills: [], swaps: [], changes: [] };
  // Changes are reported only for rollups with planned steps.
  const planned: ResourceChange[] = [];
  for (const declaration of dependencyOrder(declared, context)) {
    const result = shapes.get(declaration.name);
    if (result === undefined || 'refused' in result || !('rollup' in declaration.resource)) {
      continue;
    }
    const { shape } = result;
    const { rollup } = declaration.resource;
    const source = rollup.finer === undefined ? undefined : shapes.get(rollup.finer);
    const resource = declaration.name;
    const current = installed.rollups.find((rollup) => rollup.table === shape.target);
    const state = installedState(current);
    planned.push({ resource, kind: 'rollup', name: shape.target, change: ROLLUP_CHANGE[state] });
    const metadata = (statement: ResourceStatement) => {
      steps.metadata.push({ resource, metadata: statement });
    };
    const record = (change: LedgerChange) => {
      steps.metadata.push({ resource, ledger: ledgerChanges(table, [change]) });
    };
    const fromHash = source !== undefined && 'shape' in source ? source.shape.hash : null;
    const owner = { declaration: declaration.name, frame_id: declaration.frameId };
    // The target carries its owner as its comment.
    const comment = renderRollupComment(shape, owner);
    const commented = context.targetComments.get(shape.target) === resourceComment(owner);
    // A recorded rollup takes the owner of the entry that now declares it, such as after its file moved.
    if (
      current !== undefined &&
      (current.owner.declaration !== owner.declaration || current.owner.frame_id !== owner.frame_id)
    ) {
      record({
        own: { name: shape.target, declaration: owner.declaration, frameId: owner.frame_id },
      });
    }
    // The hash leaves out the retention, so an installed target keeps its
    // name when only the retention changes; its TTL is changed in place.
    const retentionMs = shape.retention === undefined ? null : intervalToMs(shape.retention);
    const keepsTarget = state === 'ready' || state === 'backfilling' || state === 'retired';
    if (keepsTarget && current!.retentionMs !== retentionMs) {
      // The TTL change completes before the ledger records it. Buckets the
      // old retention already deleted stay deleted, so the covered range
      // starts no earlier than the oldest bucket it kept.
      metadata(renderRollupRetention(shape));
      const covered = current!.covered;
      const keptFromMs = oldestKeptBucket(current!.retentionMs, shape.grainMs, context.nowMs);
      record({
        update: {
          name: shape.target,
          update: {
            shape: ledgerShape(shape, rollupFieldNames(rollup.measures), fromHash),
            ...(covered !== null && covered.fromMs < keptFromMs
              ? { coveredFromMs: keptFromMs }
              : {}),
          },
        },
      });
    }
    if (keepsTarget && !commented) {
      metadata(comment);
    }
    if (state === 'ready') {
      // A publication whose stable views failed left the target ready and the view elsewhere.
      if (context.stableViews.get(leafName(shape.stable)) !== leafName(shape.target)) {
        steps.swaps.push({ resource, swap: renderRollupStableView(shape) });
      }
      continue;
    }
    if (state === 'retired') {
      record({ reinstate: { name: shape.target } });
    }
    if (state === 'absent' || state === 'creating') {
      const leftover = 'which an interrupted installation may have left behind';
      const dropView = dropStatement(
        'VIEW',
        shape.materializedView,
        `Drop ${shape.materializedView}, ${leftover}`,
      );
      const dropTarget = dropStatement('TABLE', shape.target, `Drop ${shape.target}, ${leftover}`);
      const drainDescription = `Wait for running inserts to finish before dropping ${shape.target}`;
      const target = renderRollupTarget(shape);
      // Replace leftover objects only when the ledger records an interrupted
      // creation. An unrecorded target belongs to another owner; CREATE fails.
      if (state === 'creating') {
        metadata(dropView);
        // An insert that started while the view existed can still write to the target.
        steps.metadata.push(drainStep(resource, drainDescription));
        metadata(dropTarget);
      }
      record({
        record: {
          rollup: creatingRollup({
            table,
            declaration: declaration.name,
            frameId: declaration.frameId,
            measures: rollupFieldNames(rollup.measures),
            from: fromHash,
            shape,
            nowMs: context.nowMs,
          }),
        },
      });
      metadata(target);
      steps.metadata.push({
        resource,
        cutover: cutoverStep(shape, {
          view: dropView,
          drain: resourceDrain(drainDescription),
          target: [dropTarget, target],
        }),
      });
      // After the cutover, which may recreate the target.
      metadata(comment);
    }
    if (!(state === 'retired' && current!.ready)) {
      steps.backfills.push({
        resource,
        backfill: backfillStep(shape, result.tableShape, heldFrom(source, installed)),
      });
    }
    steps.swaps.push({ resource, swap: renderRollupStableView(shape) });
  }
  const stepped = new Set(
    [...steps.metadata, ...steps.backfills, ...steps.swaps].map((step) => step.resource),
  );
  steps.changes.push(...planned.filter((change) => stepped.has(change.resource)));
  return steps;
}

type InstalledState = 'absent' | 'creating' | 'backfilling' | 'ready' | 'retired';

/**
 * Maps an installed rollup to the state used by the planner.
 */
function installedState(rollup: InstalledRollup | undefined): InstalledState {
  if (rollup === undefined) {
    return 'absent';
  }
  if (rollup.retired) {
    return rollup.covered === null && !rollup.ready ? 'creating' : 'retired';
  }
  if (rollup.ready) {
    return 'ready';
  }
  return rollup.covered === null ? 'creating' : 'backfilling';
}

/**
 * Builds the cutover step for a rollup's materialized view.
 */
function cutoverStep(
  shape: ClickHouseRollupShape,
  discard: ResourceCutoverDiscard,
): ResourceCutover {
  return {
    description:
      `Feed ${shape.target} through ${shape.materializedView} from rows at or after a cutover ` +
      `${ROLLUP_CUTOVER_LEAD_MS / SECOND_MS} s after its creation`,
    leadMs: ROLLUP_CUTOVER_LEAD_MS,
    alignMs: 'rollup' in shape.source ? shape.source.rollup.grainMs : SECOND_MS,
    probe: 'table' in shape.source ? renderRollupProbe(shape) : null,
    create: renderRollupMaterializedView(shape),
    discard,
    record: (cutoverMs) => ({
      update: {
        name: shape.target,
        update: {
          state: 'backfilling',
          cutoverMs,
          covered: { fromMs: cutoverMs, toMs: cutoverMs },
        },
      },
    }),
  };
}

/** Returns the rollup shape stored in the ledger. */
function ledgerShape(
  shape: ClickHouseRollupShape,
  measures: readonly string[],
  from: string | null,
): LedgerShape {
  return {
    grainMs: shape.grainMs,
    dimensions: shape.dimensions.map((dimension) => ({
      name: dimension.name,
      sql: clickhouseDialect.render(dimension.expression).sql,
    })),
    measures: [...measures],
    from,
    stable: shape.stable,
    materializedView: shape.materializedView,
    retentionMs: shape.retention === undefined ? null : intervalToMs(shape.retention),
    definition: ledgerDefinition(shape.definition),
  };
}

/** The shape's recorded definitions as ClickHouse SQL. */
function ledgerDefinition(definition: InstalledRollupDefinition): LedgerDefinition {
  const sql = (node: QueryExpressionNode) => clickhouseDialect.render(node).sql;
  return {
    timestamp: sql(definition.timestamp),
    dimensions: definition.dimensions.map(({ name, definition: stored }) => ({
      name,
      sql: sql(stored),
    })),
    where: definition.where.map(sql),
    states: definition.states.map(({ name, definition: state, merge }) => ({
      name,
      sql: sql(state),
      merge,
    })),
  };
}

/** Returns the initial ledger resource for a rollup. */
function creatingRollup(options: {
  table: string;
  declaration: string;
  frameId: string;
  /** The measures the declaration names. */
  measures: readonly string[];
  /** The full hash of the rollup a cascade reads, or `null`. */
  from: string | null;
  shape: ClickHouseRollupShape;
  nowMs: number;
}): LedgerRollup {
  const { table, shape, nowMs } = options;
  return {
    name: shape.target,
    source: table,
    declaration: options.declaration,
    frameId: options.frameId,
    hash: shape.hash,
    state: 'creating',
    cutoverMs: null,
    covered: null,
    shape: ledgerShape(shape, options.measures, options.from),
    createdAtMs: nowMs,
    readyAtMs: null,
    retiredAtMs: null,
    retainUntilMs: null,
  };
}

/**
 * Builds a backfill step for the ledger's unfilled range. A cascade reads the
 * finer variant from `heldFromMs` onward and the view table before that point.
 */
function backfillStep(
  shape: ClickHouseRollupShape,
  tableShape: ClickHouseRollupShape | null,
  heldFromMs: number | null,
): ResourceBackfill {
  const chunk =
    tableShape === null
      ? renderRollupBackfill(shape)
      : heldFromMs === null
        ? renderRollupBackfill(tableShape)
        : renderCascadeBackfill(shape, tableShape, heldFromMs);
  const chunks =
    tableShape === null
      ? renderRollupBackfillDays(shape, null)
      : renderRollupBackfillDays(tableShape, heldFromMs === null ? null : { shape, heldFromMs });
  return {
    description:
      `Backfill ${shape.target} with the source rows below the cutover` +
      (shape.retention === undefined ? '' : ' within its retention') +
      ', one chunk per UTC day with source rows, newest first',
    object: shape.target,
    chunks,
    chunkMs: ROLLUP_BACKFILL_CHUNK_MS,
    chunk,
    progress: ({ fromMs, complete }) => ({
      update: {
        name: shape.target,
        update: complete
          ? { coveredFromMs: fromMs, state: 'ready', readyAt: 'now' }
          : { coveredFromMs: fromMs },
      },
    }),
  };
}

/**
 * Returns the start of the first complete bucket in the finer variant's
 * covered range, or `null` when that variant is not ready.
 */
function heldFrom(
  source: DerivedRollupShape | undefined,
  installed: InstalledResources,
): number | null {
  if (source === undefined || 'refused' in source) {
    return null;
  }
  const finer = installed.rollups.find((rollup) => rollup.table === source.shape.target);
  if (finer === undefined || !finer.ready || finer.covered === null) {
    return null;
  }
  const { grainMs } = source.shape;
  return Math.ceil(finer.covered.fromMs / grainMs) * grainMs;
}

/** A ledger step applying `changes` to the ledger of `table`. */
export function ledgerChanges(
  table: string,
  changes: readonly LedgerChange[],
): ResourceLedgerChanges {
  return {
    description: changes.map((change) => describeLedgerChange(table, change)).join('; '),
    changes,
  };
}

/** Returns declarations with cascade sources before dependent rollups. */
function dependencyOrder(
  declared: readonly DeclaredResource[],
  context: ResourceContext,
): DeclaredResource[] {
  const names = new Set(declared.map((declaration) => declaration.name));
  const ordered: DeclaredResource[] = [];
  const placed = new Set<string>();
  const place = (declaration: DeclaredResource, depth: number): void => {
    if (placed.has(declaration.name) || depth > declared.length) {
      return;
    }
    if ('rollup' in declaration.resource && declaration.resource.rollup.finer !== undefined) {
      const source = context.declarations.get(declaration.resource.rollup.finer);
      if (source !== undefined && names.has(source.name)) {
        place(source, depth + 1);
      }
    }
    placed.add(declaration.name);
    ordered.push(declaration);
  };
  for (const declaration of declared) {
    place(declaration, 0);
  }
  return ordered;
}
