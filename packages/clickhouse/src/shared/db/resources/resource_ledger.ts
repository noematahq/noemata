import { quoteIdentifierIfNeeded } from '@noemata/clickhouse-sql/text.ts';
import type { Keys } from '@noemata/std-types/keys.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { LedgerFormatError } from './resource_install_errors.ts';

/** Tracks a rollup's installation state. */
export type LedgerState = 'creating' | 'backfilling' | 'ready' | 'retired';

/** Stores the rollup shape in the ledger. */
export interface LedgerShape {
  grainMs: number;
  /** Lists dimension columns and their source expressions in sort order. */
  dimensions: readonly { name: string; sql: string }[];
  /** Lists the measures named by the declaration. */
  measures: readonly string[];
  /** Stores the source rollup's full hash, or `null` when the source is a table. */
  from: string | null;
  /** Names the stable view. */
  stable: string;
  /** Names the materialized view. */
  materializedView: string;
  /** Stores target retention in milliseconds, or `null` when the target has no TTL. */
  retentionMs: number | null;
  /** Stores the rollup definition as ClickHouse SQL over the source table's physical columns. */
  definition: LedgerDefinition;
}

/** Stores a rollup definition as ClickHouse SQL over the source table's physical columns. */
export interface LedgerDefinition {
  timestamp: string;
  dimensions: readonly { name: string; sql: string }[];
  where: readonly string[];
  states: readonly { name: string; sql: string; merge: string }[];
}

/** Stores the common fields for each resource in the ledger. */
export interface LedgerResourceBase {
  /** Names the object with a `__nm_*` name or its rollup target's database-qualified name. */
  name: string;
  /** Names the physical table that owns the object. */
  source: string;
  /** Identifies the declaration that installed the object as `<path>#<key>`. */
  declaration: string;
  /** Frame ID associated with the resources file that declares this resource. */
  frameId: string;
  createdAtMs: number;
  /** Stores the retirement time, or `null` while the object is active. */
  retiredAtMs: number | null;
  /** Stores when prune may drop the object, or `null` while it is active. */
  retainUntilMs: number | null;
}

/** Tracks an object that a `MATERIALIZE` mutation writes into existing parts. */
export interface MaterializedResourceBase extends LedgerResourceBase {
  /** Stores the completion time, or `null` while the mutation is pending. */
  materializedAtMs: number | null;
}

/** Describes a stored `__nm_*` column. */
export interface LedgerColumn extends MaterializedResourceBase {
  /** Stores the expression as ClickHouse SQL over the physical columns. */
  expression: string;
  /** Stores the column type in ClickHouse syntax. */
  type: string;
}

/** Describes a `__nm_*` skip index. */
export interface LedgerIndex extends MaterializedResourceBase {
  /** Stores the indexed expression as ClickHouse SQL. */
  expression: string;
  /** Stores the index type in ClickHouse syntax, such as `bloom_filter(0.01)`. */
  type: string;
}

/** Describes a `__nm_*` projection. */
export interface LedgerProjection extends MaterializedResourceBase {
  /** Stores the projection's sort key as ClickHouse SQL expressions. */
  orderBy: readonly string[];
  /** Lists the stored columns or records `all` to include every column. */
  columns: readonly string[] | 'all';
}

/** Describes a rollup target table populated by a materialized view. */
export interface LedgerRollup extends LedgerResourceBase {
  /** Stores the full content hash; the target name uses its first eight characters. */
  hash: string;
  state: LedgerState;
  /**
   * Epoch milliseconds from which the materialized view writes source rows,
   * or `null` until the view exists.
   */
  cutoverMs: number | null;
  /** Stores the backfilled range below the cutover, or `null` before the first chunk. */
  covered: { fromMs: number; toMs: number } | null;
  shape: LedgerShape;
  /** Stores the backfill completion time, or `null` while the backfill is pending. */
  readyAtMs: number | null;
}

/** Describes columns, indexes, and projections that use `MATERIALIZE` mutations. */
export type LedgerAccelerator =
  { column: LedgerColumn } | { index: LedgerIndex } | { projection: LedgerProjection };

/** Records a deployment-owned object in the ledger under its resource kind. */
export type LedgerResource = LedgerAccelerator | { rollup: LedgerRollup };

/** Identifies a resource kind in the ledger. */
export type LedgerResourceKind = Keys<LedgerResource>;

/** Identifies a `__nm_*` object kind on a physical table. */
export type AcceleratorKind = Exclude<LedgerResourceKind, 'rollup'>;

/** Returns the common fields for `resource`. */
export function ledgerResourceFields(resource: LedgerResource): LedgerResourceBase {
  return fromExternalVariant(resource).value;
}

/** Returns the kind and common fields for `accelerator`. */
export function acceleratorFields(accelerator: LedgerAccelerator): {
  kind: AcceleratorKind;
  fields: MaterializedResourceBase;
} {
  const { type, value } = fromExternalVariant(accelerator);
  return { kind: type, fields: value };
}

/** Lists deployment-owned resources for one physical table. */
export interface TableLedger {
  /** Lists resources sorted by name. */
  resources: readonly LedgerResource[];
}

export const EMPTY_TABLE_LEDGER: TableLedger = { resources: [] };

/** Returns the rollups recorded in `ledger`. */
export function ledgerRollups(ledger: TableLedger): LedgerRollup[] {
  return ledger.resources.flatMap((resource) => ('rollup' in resource ? [resource.rollup] : []));
}

/** Returns the columns, indexes, and projections recorded in `ledger`. */
export function ledgerAccelerators(ledger: TableLedger): LedgerAccelerator[] {
  return ledger.resources.filter(
    (resource): resource is LedgerAccelerator => !('rollup' in resource),
  );
}

/** Names the directory that contains resource ledger files. */
const RESOURCE_LEDGER_DIR = '.shared/resources';

/** Returns the ledger file path for `table`. */
export function ledgerPath(table: string): string {
  return `${RESOURCE_LEDGER_DIR}/${table}.json`;
}

/** Returns the table name from a ledger path, or `null` when the path is unrelated. */
export function ledgerTableOf(path: string): string | null {
  const prefix = `${RESOURCE_LEDGER_DIR}/`;
  return path.startsWith(prefix) && path.endsWith('.json')
    ? path.slice(prefix.length, -'.json'.length)
    : null;
}

/** Describes a ledger change for one table; `nowMs` supplies recorded timestamps. */
export type LedgerChange =
  /** Records `resource` and replaces any resource with the same name. */
  | { record: LedgerResource }
  /** Updates the progress of a recorded rollup named `name`. */
  | { update: { name: string; update: LedgerRollupUpdate } }
  /** Records when the `MATERIALIZE` mutation for accelerator `name` completes. */
  | { materialized: { name: string } }
  /** Records the declaration that now owns `name`, such as after a file move. */
  | { own: { name: string; declaration: string; frameId: string } }
  /** Retires `name` for `retainMs` milliseconds. */
  | { retire: { name: string; retainMs: number } }
  /** Clears the retirement of `name`; a rollup returns to `ready`, or to `backfilling` before its backfill completed. */
  | { reinstate: { name: string } }
  /**
   * Clears the cutover, covered range, and ready time of rollup `name`.
   * Prune records this change before dropping the rollup's materialized view.
   */
  | { invalidate: { name: string } }
  /** Removes `name` after prune drops the object. */
  | { remove: { name: string } };

/** Describes a rollup progress update. */
export interface LedgerRollupUpdate {
  state?: LedgerState;
  /** Sets the cutover time for the rollup's materialized view. */
  cutoverMs?: number;
  /** Sets both endpoints of the filled range. */
  covered?: { fromMs: number; toMs: number };
  /** Moves the start of the filled range and preserves its end. */
  coveredFromMs?: number;
  readyAt?: 'now';
  /** Replaces the recorded shape, for example when retention changes. */
  shape?: LedgerShape;
}

/** Returns `ledger` after applying `change` at `nowMs`. */
export function applyLedgerChange(
  ledger: TableLedger,
  change: LedgerChange,
  nowMs: number,
): TableLedger {
  const nameOf = (resource: LedgerResource) => ledgerResourceFields(resource).name;
  if ('record' in change) {
    const recorded = nameOf(change.record);
    const others = ledger.resources.filter((resource) => nameOf(resource) !== recorded);
    return { resources: sortedBy([...others, change.record], nameOf) };
  }
  if ('remove' in change) {
    return {
      resources: ledger.resources.filter((resource) => nameOf(resource) !== change.remove.name),
    };
  }
  const [name, apply] = changedResource(change, nowMs);
  return {
    resources: ledger.resources.map((resource) =>
      nameOf(resource) === name ? apply(resource) : resource,
    ),
  };
}

/** Returns the name that `change` targets and the updated resource. */
function changedResource(
  change: Exclude<LedgerChange, { record: LedgerResource } | { remove: { name: string } }>,
  nowMs: number,
): [string, (resource: LedgerResource) => LedgerResource] {
  if ('update' in change) {
    const { update } = change.update;
    return [
      change.update.name,
      (resource) =>
        'rollup' in resource ? { rollup: updatedRollup(resource.rollup, update, nowMs) } : resource,
    ];
  }
  if ('materialized' in change) {
    return [
      change.materialized.name,
      (resource) =>
        'rollup' in resource
          ? resource
          : withAcceleratorFields(resource, { materializedAtMs: nowMs }),
    ];
  }
  if ('own' in change) {
    const { declaration, frameId } = change.own;
    return [change.own.name, (resource) => withFields(resource, { declaration, frameId })];
  }
  if ('retire' in change) {
    const retired = { retiredAtMs: nowMs, retainUntilMs: nowMs + change.retire.retainMs };
    return [
      change.retire.name,
      (resource) =>
        'rollup' in resource
          ? { rollup: { ...resource.rollup, ...retired, state: 'retired' } }
          : withFields(resource, retired),
    ];
  }
  if ('invalidate' in change) {
    return [
      change.invalidate.name,
      (resource) =>
        'rollup' in resource
          ? { rollup: { ...resource.rollup, cutoverMs: null, covered: null, readyAtMs: null } }
          : resource,
    ];
  }
  const cleared = { retiredAtMs: null, retainUntilMs: null };
  return [
    change.reinstate.name,
    (resource) =>
      'rollup' in resource
        ? {
            rollup: {
              ...resource.rollup,
              ...cleared,
              state: resource.rollup.readyAtMs === null ? 'backfilling' : 'ready',
            },
          }
        : withFields(resource, cleared),
  ];
}

/** Returns `resource` with its common fields replaced by `fields`. */
function withFields(resource: LedgerResource, fields: Partial<LedgerResourceBase>): LedgerResource {
  return 'rollup' in resource
    ? { rollup: { ...resource.rollup, ...fields } }
    : withAcceleratorFields(resource, fields);
}

/** Returns `accelerator` with its common fields replaced by `fields`. */
function withAcceleratorFields(
  accelerator: LedgerAccelerator,
  fields: Partial<MaterializedResourceBase>,
): LedgerAccelerator {
  if ('column' in accelerator) {
    return { column: { ...accelerator.column, ...fields } };
  }
  if ('index' in accelerator) {
    return { index: { ...accelerator.index, ...fields } };
  }
  return { projection: { ...accelerator.projection, ...fields } };
}

function updatedRollup(
  rollup: LedgerRollup,
  update: LedgerRollupUpdate,
  nowMs: number,
): LedgerRollup {
  const next: LedgerRollup = { ...rollup };
  if (update.state !== undefined) {
    next.state = update.state;
  }
  if (update.cutoverMs !== undefined) {
    next.cutoverMs = update.cutoverMs;
  }
  if (update.covered !== undefined) {
    next.covered = update.covered;
  }
  if (update.coveredFromMs !== undefined && next.covered !== null) {
    next.covered = { ...next.covered, fromMs: update.coveredFromMs };
  }
  if (update.shape !== undefined) {
    next.shape = update.shape;
  }
  if (update.readyAt === 'now') {
    next.readyAtMs = nowMs;
  }
  return next;
}

/** An operator-facing description of `change` to the ledger of `table`. */
export function describeLedgerChange(table: string, change: LedgerChange): string {
  const where = `in the ledger of ${table}`;
  if ('record' in change) {
    const { type, value } = fromExternalVariant(change.record);
    return 'rollup' in change.record
      ? `Record ${value.name} as ${change.record.rollup.state} ${where}`
      : `Record the ${type} ${value.name} as installed ${where}`;
  }
  if ('update' in change) {
    return `Record ${describeUpdate(change.update.update)} for ${change.update.name} ${where}`;
  }
  if ('materialized' in change) {
    return `Record the materialization of ${change.materialized.name} ${where}`;
  }
  if ('own' in change) {
    const { name, declaration, frameId } = change.own;
    return `Record ${declaration} of frame ${frameId} as the declaration of ${name} ${where}`;
  }
  if ('retire' in change) {
    return `Retire ${change.retire.name} ${where}`;
  }
  if ('reinstate' in change) {
    return `Remove the retirement of ${change.reinstate.name} ${where}`;
  }
  if ('invalidate' in change) {
    return `Clear rollup progress for ${change.invalidate.name} ${where}`;
  }
  return `Remove ${change.remove.name} ${where}`;
}

function describeUpdate(update: LedgerRollupUpdate): string {
  const parts: string[] = [];
  if (update.state !== undefined) {
    parts.push(`state ${update.state}`);
  }
  if (update.cutoverMs !== undefined) {
    parts.push(`the cutover ${new Date(update.cutoverMs).toISOString()}`);
  }
  if (update.covered !== undefined) {
    parts.push(
      `the range ${new Date(update.covered.fromMs).toISOString()} to ${new Date(update.covered.toMs).toISOString()}`,
    );
  }
  if (update.coveredFromMs !== undefined) {
    parts.push(`the range from ${new Date(update.coveredFromMs).toISOString()}`);
  }
  if (update.shape !== undefined) {
    parts.push(
      update.shape.retentionMs === null
        ? 'no retention'
        : `the retention of ${update.shape.retentionMs} ms`,
    );
  }
  return parts.length === 0 ? 'a new version' : parts.join(' and ');
}

/** The version of the ledger file format. */
const LEDGER_FORMAT = 3;

/** A ledger file as JSON. */
interface TableLedgerJSON {
  format: number;
  resources: LedgerResourceJSON[];
}

interface LedgerResourceBaseJSON {
  name: string;
  declaration: string;
  frame_id: string;
  created_at_ms: number;
  retired_at_ms: number | null;
  retain_until_ms: number | null;
}

interface LedgerExpressionJSON extends LedgerResourceBaseJSON {
  expression: string;
  type: string;
  materialized_at_ms: number | null;
}

interface LedgerProjectionJSON extends LedgerResourceBaseJSON {
  order_by: string[];
  columns: string[] | 'all';
  materialized_at_ms: number | null;
}

interface LedgerRollupJSON extends LedgerResourceBaseJSON {
  hash: string;
  state: LedgerState;
  cutover_ms: number | null;
  covered: { from_ms: number; to_ms: number } | null;
  shape: {
    grain_ms: number;
    dimensions: { name: string; sql: string }[];
    measures: string[];
    from: string | null;
    stable: string;
    materialized_view: string;
    retention_ms: number | null;
    definition: {
      timestamp: string;
      dimensions: { name: string; sql: string }[];
      where: string[];
      states: { name: string; sql: string; merge: string }[];
    };
  };
  ready_at_ms: number | null;
}

type LedgerResourceJSON =
  | { column: LedgerExpressionJSON }
  | { index: LedgerExpressionJSON }
  | { projection: LedgerProjectionJSON }
  | { rollup: LedgerRollupJSON };

const LEDGER_STATES: readonly LedgerState[] = ['creating', 'backfilling', 'ready', 'retired'];
const RESOURCE_KINDS: readonly LedgerResourceKind[] = ['column', 'index', 'projection', 'rollup'];

/** Serializes `ledger` as JSON. */
export function serializeTableLedger(ledger: TableLedger): string {
  const json: TableLedgerJSON = {
    format: LEDGER_FORMAT,
    resources: ledger.resources.map(resourceJSON),
  };
  return `${JSON.stringify(json, null, 2)}\n`;
}

function resourceJSON(resource: LedgerResource): LedgerResourceJSON {
  const fields = ledgerResourceFields(resource);
  const base: LedgerResourceBaseJSON = {
    name: fields.name,
    declaration: fields.declaration,
    frame_id: fields.frameId,
    created_at_ms: fields.createdAtMs,
    retired_at_ms: fields.retiredAtMs,
    retain_until_ms: fields.retainUntilMs,
  };
  if ('column' in resource) {
    return { column: expressionJSON(base, resource.column) };
  }
  if ('index' in resource) {
    return { index: expressionJSON(base, resource.index) };
  }
  if ('projection' in resource) {
    const { projection } = resource;
    return {
      projection: {
        ...base,
        order_by: [...projection.orderBy],
        columns: projection.columns === 'all' ? 'all' : [...projection.columns],
        materialized_at_ms: projection.materializedAtMs,
      },
    };
  }
  const { rollup } = resource;
  const { shape } = rollup;
  return {
    rollup: {
      ...base,
      hash: rollup.hash,
      state: rollup.state,
      cutover_ms: rollup.cutoverMs,
      covered:
        rollup.covered === null
          ? null
          : { from_ms: rollup.covered.fromMs, to_ms: rollup.covered.toMs },
      shape: {
        grain_ms: shape.grainMs,
        dimensions: shape.dimensions.map(({ name, sql }) => ({ name, sql })),
        measures: [...shape.measures],
        from: shape.from,
        stable: shape.stable,
        materialized_view: shape.materializedView,
        retention_ms: shape.retentionMs,
        definition: {
          timestamp: shape.definition.timestamp,
          dimensions: shape.definition.dimensions.map(({ name, sql }) => ({ name, sql })),
          where: [...shape.definition.where],
          states: shape.definition.states.map(({ name, sql, merge }) => ({ name, sql, merge })),
        },
      },
      ready_at_ms: rollup.readyAtMs,
    },
  };
}

function expressionJSON(
  base: LedgerResourceBaseJSON,
  resource: LedgerColumn | LedgerIndex,
): LedgerExpressionJSON {
  return {
    ...base,
    expression: resource.expression,
    type: resource.type,
    materialized_at_ms: resource.materializedAtMs,
  };
}

/** Parses ledger JSON for `table` and throws {@link LedgerFormatError} for an unsupported format. */
export function deserializeTableLedger(table: string, text: string): TableLedger {
  const json = JSON.parse(text) as TableLedgerJSON;
  if (json.format !== LEDGER_FORMAT) {
    throw new LedgerFormatError(table, json.format, LEDGER_FORMAT);
  }
  return { resources: json.resources.map((resource) => ledgerResource(table, resource)) };
}

function ledgerResource(source: string, json: LedgerResourceJSON): LedgerResource {
  const kinds = Object.keys(json);
  if (kinds.length !== 1 || !RESOURCE_KINDS.some((kind) => kind === kinds[0])) {
    throw new Error(`Unknown ledger resource kind "${kinds.join(', ')}" in ${source}`);
  }
  const { value } = fromExternalVariant(json);
  const base: LedgerResourceBase = {
    name: value.name,
    source,
    declaration: value.declaration,
    frameId: value.frame_id,
    createdAtMs: value.created_at_ms,
    retiredAtMs: value.retired_at_ms,
    retainUntilMs: value.retain_until_ms,
  };
  if ('column' in json) {
    return { column: expressionResource(base, json.column) };
  }
  if ('index' in json) {
    return { index: expressionResource(base, json.index) };
  }
  if ('projection' in json) {
    const { projection } = json;
    return {
      projection: {
        ...base,
        orderBy: projection.order_by,
        columns: projection.columns,
        materializedAtMs: projection.materialized_at_ms,
      },
    };
  }
  const { rollup } = json;
  if (!LEDGER_STATES.includes(rollup.state)) {
    throw new Error(`Unknown ledger state "${rollup.state}" for ${rollup.name}`);
  }
  const { shape } = rollup;
  return {
    rollup: {
      ...base,
      hash: rollup.hash,
      state: rollup.state,
      cutoverMs: rollup.cutover_ms,
      covered:
        rollup.covered === null
          ? null
          : { fromMs: rollup.covered.from_ms, toMs: rollup.covered.to_ms },
      shape: {
        grainMs: shape.grain_ms,
        dimensions: shape.dimensions,
        measures: shape.measures,
        from: shape.from,
        stable: shape.stable,
        materializedView: shape.materialized_view,
        retentionMs: shape.retention_ms,
        definition: shape.definition,
      },
      readyAtMs: rollup.ready_at_ms,
    },
  };
}

function expressionResource(
  base: LedgerResourceBase,
  json: LedgerExpressionJSON,
): LedgerColumn & LedgerIndex {
  return {
    ...base,
    expression: json.expression,
    type: json.type,
    materializedAtMs: json.materialized_at_ms,
  };
}

function sortedBy<T>(items: T[], key: (item: T) => string): T[] {
  return items.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Returns the database in a `db.table` name, or `null` for a bare table name. */
export function databaseOf(table: string): string | null {
  const dot = table.includes('`') ? -1 : table.indexOf('.');
  return dot === -1 ? null : table.slice(0, dot);
}

/** `table` qualified with `database` when its name is bare. */
export function qualifiedTable(table: string, database: string): string {
  return databaseOf(table) === null ? `${database}.${table}` : table;
}

/** A table name as SQL, each part quoted when it needs to be. */
export function quoteTable(name: string): string {
  return name.split('.').map(quoteIdentifierIfNeeded).join('.');
}
