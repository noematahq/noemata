import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  ColumnResource,
  DeclaredResource,
  IndexKind,
  ProjectionResource,
} from '@noemata/db/resources/db_resource.ts';
import type {
  ProjectionItem,
  ResourceContext,
  ResourceSupport,
} from '@noemata/frames/shared/db/resources/resource_driver.ts';
import type { ResourceTable } from '@noemata/frames/shared/db/resources/resolve_resource_table.ts';
import type { ViewRelationNode } from '@noemata/frames/shared/view/model/view_relation_node.ts';
import { UnsupportedResourceError } from '@noemata/frames/shared/db/resources/resource_errors.ts';
import {
  viewTableRef,
  type ResourceNode,
} from '@noemata/frames/shared/db/resources/resource_node.ts';
import type {
  InstalledColumn,
  InstalledResources,
  ResourceOwner,
} from '@noemata/db/resources/installed_resources.ts';
import { quoteString } from '@noemata/clickhouse-sql/text.ts';
import type { DefinitionKeys } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import {
  databaseOf,
  qualifiedTable,
  type AcceleratorKind,
  type LedgerAccelerator,
} from './resources/resource_ledger.ts';
import { resourceComment } from './resources/resource_comment.ts';
import type {
  ResourceAction,
  ResourceChange,
  ResourceChangeKind,
  ResourceStep,
} from './resources/resource_steps.ts';
import { derivedRollupShape, ledgerChanges, planClickHouseRollups } from './rollup/rollup_plan.ts';
import { declaredTableKeys } from './rollup/table_definition_keys.ts';
import { storedValueDrift } from './resources/stored_value_drift.ts';

/** Prefixes the column, index, and projection names Noemata installs. */
const INSTALLED_NAME_PREFIX = '__nm_';

const COLUMN_CODEC = 'CODEC(ZSTD(1))';

/** Stores OTel attribute-map values as `LowCardinality(String)` columns. */
const MAP_SUBSCRIPT_TYPE = 'LowCardinality(String)';

/** Maps each index kind to its ClickHouse type and granularity. */
const INDEX_TYPES: Record<IndexKind, { type: string; granularity: string }> = {
  bloom_filter: { type: 'bloom_filter(0.01)', granularity: ' GRANULARITY 1' },
  minmax: { type: 'minmax', granularity: ' GRANULARITY 1' },
  set: { type: 'set(1000)', granularity: ' GRANULARITY 1' },
  // A text index sets its own granularity, one index granule per part.
  text: { type: "text(tokenizer = 'splitByNonAlpha')", granularity: '' },
};

/**
 * Returns the type ClickHouse assigns to `expression`, adjusted for a stored
 * column. String Map subscripts use `LowCardinality(String)`. Other
 * `LowCardinality` types are removed because ClickHouse rejects them for
 * stored non-string columns.
 */
export function storedColumnType(expression: string, described: string): string {
  const node = NodeRead.of(clickhouseDialect.parseExpressionOrRaw(q.uncached, expression)).view();
  if (
    node.is('subscript') &&
    node.field('expression').view().is('identifier') &&
    described === 'String'
  ) {
    return MAP_SUBSCRIPT_TYPE;
  }
  const inner = /^LowCardinality\((.*)\)$/.exec(described)?.[1];
  return inner === undefined || /^(Nullable\()?(Fixed)?String/.test(inner) ? described : inner;
}

/** A column declaration and the expression its stored column contains. */
export interface StoredColumnDeclaration {
  declaration: DeclaredResource;
  /** The entry's expression over the table's physical columns. */
  stored: QueryExpressionNode;
}

/**
 * Returns the column declarations that create stored columns and have no
 * explicit `type`, each with the expression its column stores. Throws
 * {@link UnsupportedResourceError} for a column entry the table cannot plan.
 */
export function untypedStoredColumns(
  declared: readonly DeclaredResource[],
  context: ResourceContext,
): StoredColumnDeclaration[] {
  const projected = projectedKeys(declared, context);
  const untyped: StoredColumnDeclaration[] = [];
  for (const declaration of declared) {
    const { resource } = declaration;
    if (!('column' in resource) || resource.column.type !== undefined) {
      continue;
    }
    const role = declaredColumnRole(declaration, resource.column, projected, context);
    if ('refused' in role) {
      throw new UnsupportedResourceError(declaration.name, role.refused);
    }
    if ('stored' in role) {
      untyped.push({ declaration, stored: role.stored });
    }
  }
  return untyped;
}

/**
 * The resource installed for a column entry: a physical column, a stored
 * expression, or an index expression. Row scalar names expand to their bodies.
 */
type ColumnRole =
  | { physical: string; index: IndexKind }
  | { stored: QueryExpressionNode }
  | { indexed: QueryExpressionNode; index: IndexKind };

/** The `projected` keys of a column planned without the projections of its table. */
const NO_PROJECTED_KEYS: ReadonlySet<string> = new Set();

/**
 * The role of `column` on the view table of `declaration`, or why it cannot
 * be planned. `projected` holds the definition keys that projections on the
 * table read.
 */
function declaredColumnRole(
  declaration: DeclaredResource,
  column: ColumnResource,
  projected: ReadonlySet<string>,
  context: ResourceContext,
): ColumnRole | { refused: string } {
  const table = context.tables.get(declaration.table);
  if (table === undefined) {
    return { refused: `the view table ${declaration.table} does not resolve` };
  }
  return tableColumnRole(table, column, projected);
}

/**
 * The role of `column` on the view table `table`, or why it cannot be
 * planned. `projected` holds the definition keys that projections on the
 * table read.
 */
function tableColumnRole(
  table: ResourceTable,
  column: ColumnResource,
  projected: ReadonlySet<string>,
): ColumnRole | { refused: string } {
  const declared = declaredTableKeys(table.table);
  if ('refused' in declared) {
    return { refused: `the view table does not compile: ${declared.refused}` };
  }
  return columnRole(column, projected, declared.keys);
}

/** A physical column or an expression over physical columns. */
type RowExpression =
  { physical: string } | { expression: QueryExpressionNode } | { refused: string };

/**
 * Resolves a row expression against a view table's keys. Row scalar names
 * expand to their expressions, and a scalar whose expression is a physical
 * column is that column. Refuses aggregate or window scalars, unexpandable
 * expressions, and expressions whose stored value can differ from a query's
 * ({@link storedValueDrift}).
 */
function rowExpression(text: string, keys: DefinitionKeys): RowExpression {
  const node = clickhouseDialect.parseExpressionOrRaw(q.uncached, text);
  const written = NodeRead.of(node).view();
  const name =
    written.is('identifier') && typeof written.node.body === 'string'
      ? written.node.body
      : undefined;
  const resolved = name === undefined ? undefined : keys.scope.get(name);
  if (name !== undefined && resolved === undefined) {
    return { physical: name };
  }
  if (resolved !== undefined && 'kept' in resolved) {
    return {
      refused: `\`${text}\` is a measure or aggregate scalar of the view table; a column stores one value per row`,
    };
  }
  const expanded = keys.expand(node);
  if ('refused' in expanded) {
    return {
      refused: `\`${text}\` does not expand over the table's columns: ${expanded.refused}`,
    };
  }
  const target = NodeRead.of(expanded.expression).view();
  if (target.is('identifier') && typeof target.node.body === 'string') {
    return { physical: target.node.body };
  }
  const drift = storedValueDrift(clickhouseDialect.render(expanded.expression).sql);
  return drift === undefined
    ? { expression: expanded.expression }
    : { refused: `\`${text}\` ${drift}` };
}

/**
 * Resolves a column entry against its view table (see {@link rowExpression}).
 * Map subscripts and expressions whose definition key is in `projected` use
 * stored columns. Entries are refused for physical columns without an
 * `index`.
 */
function columnRole(
  column: ColumnResource,
  projected: ReadonlySet<string>,
  keys: DefinitionKeys,
): ColumnRole | { refused: string } {
  const row = rowExpression(column.expression, keys);
  if ('refused' in row) {
    return row;
  }
  if ('physical' in row) {
    return physicalRole(column, row.physical);
  }
  if (
    column.index === undefined ||
    NodeRead.of(row.expression).view().is('subscript') ||
    (projected.size > 0 && projected.has(definitionKey(row.expression, clickhouseDialect)))
  ) {
    return { stored: row.expression };
  }
  return { indexed: row.expression, index: column.index };
}

/**
 * What a projection's `order_by` or `columns` item stores on the view table
 * `table`: a physical column, or the stored column of an expression, by its
 * definition key. A column entry that stores an expression of the same key
 * provides the stored column.
 */
export function projectionItem(table: ResourceTable, item: string): ProjectionItem {
  const declared = declaredTableKeys(table.table);
  if ('refused' in declared) {
    return { refused: `the view table does not compile: ${declared.refused}` };
  }
  const row = rowExpression(item, declared.keys);
  return 'expression' in row ? { stored: definitionKey(row.expression, clickhouseDialect) } : row;
}

/**
 * The definition key of the expression the `column` declaration `declaration`
 * stores, as discovery keys the installed column (`InstalledResources.columns`):
 * the expression over the physical columns of its view table, with the route's
 * values inlined. `null` for a declaration of another kind, of a physical
 * column, or whose expression does not expand.
 */
export function columnKey(declaration: ResourceNode): string | null {
  const { resource } = declaration.entry;
  if (!('column' in resource)) {
    return null;
  }
  // A projection that orders by an indexed entry stores its expression too.
  const role = tableColumnRole(declaration.table, resource.column, NO_PROJECTED_KEYS);
  if ('stored' in role) {
    return definitionKey(role.stored, clickhouseDialect);
  }
  return 'indexed' in role ? definitionKey(role.indexed, clickhouseDialect) : null;
}

/**
 * Returns the materialized column created for `declaration`, keyed and named
 * as {@link columnKey} and owned by the declaration. The type is empty because
 * installation reads it from the catalog. Returns `null` when the declaration
 * has no column key.
 */
export function clickhouseInstalledColumn(declaration: ResourceNode): InstalledColumn | null {
  const { resource } = declaration.entry;
  if (!('column' in resource)) {
    return null;
  }
  const role = tableColumnRole(declaration.table, resource.column, NO_PROJECTED_KEYS);
  const expression = 'stored' in role ? role.stored : 'indexed' in role ? role.indexed : null;
  if (expression === null) {
    return null;
  }
  return {
    name: objectName(definitionKey(expression, clickhouseDialect)),
    expression,
    type: '',
    exact: true,
    substitutable: true,
    scoped: null,
    retired: false,
    owner: { declaration: declaration.ref, frame_id: declaration.frameId, expression },
    materialized: true,
  };
}

function physicalRole(column: ColumnResource, name: string): ColumnRole | { refused: string } {
  return column.index === undefined
    ? {
        refused: `\`${column.expression}\` is the physical column ${name}; declare an \`index\` or remove the column entry`,
      }
    : { physical: name, index: column.index };
}

/** A projection item and what {@link projectionItem} resolves it to. */
type ResolvedProjectionItem = { text: string } & ({ physical: string } | { stored: string });

/** The `order_by` and `columns` items of a projection declaration, resolved on its view table. */
interface ProjectionItems {
  orderBy: ResolvedProjectionItem[];
  columns: ResolvedProjectionItem[] | undefined;
}

/** Resolves each item of a projection declaration on its view table. */
function projectionItems(
  declaration: DeclaredResource,
  projection: ProjectionResource,
  context: ResourceContext,
): ProjectionItems | { refused: string } {
  const table = context.tables.get(declaration.table);
  if (table === undefined) {
    return { refused: `the view table ${declaration.table} does not resolve` };
  }
  return resolveProjectionItems(table, projection);
}

function resolveProjectionItems(
  table: ResourceTable,
  projection: ProjectionResource,
): ProjectionItems | { refused: string } {
  const refusals: string[] = [];
  const resolve = (text: string): ResolvedProjectionItem[] => {
    const item = projectionItem(table, text);
    if ('refused' in item) {
      refusals.push(item.refused);
      return [];
    }
    return [{ text, ...item }];
  };
  const orderBy = projection.order_by.flatMap(resolve);
  const columns = projection.columns?.flatMap(resolve);
  return refusals.length > 0 ? { refused: refusals.join('; ') } : { orderBy, columns };
}

/** The `order_by` items, then the `columns` items. */
function allItems(items: ProjectionItems): ResolvedProjectionItem[] {
  return [...items.orderBy, ...(items.columns ?? [])];
}

/** The definition keys of the stored columns that the projections among `declared` read. */
function projectedKeys(
  declared: Iterable<DeclaredResource>,
  context: ResourceContext,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const declaration of declared) {
    const { resource } = declaration;
    if (!('projection' in resource)) {
      continue;
    }
    const items = projectionItems(declaration, resource.projection, context);
    if ('refused' in items) {
      continue;
    }
    for (const item of allItems(items)) {
      if ('stored' in item) {
        keys.add(item.stored);
      }
    }
  }
  return keys.size === 0 ? NO_PROJECTED_KEYS : keys;
}

/**
 * The column declarations of a context by the view table each binds to
 * (`<frame>#<name>`) and the definition key of the expression each stores.
 */
type BoundColumns = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;

/** The {@link BoundColumns} of `context`. */
function boundColumns(context: ResourceContext): BoundColumns {
  const index = new Map<string, Map<string, string[]>>();
  for (const declaration of context.declarations.values()) {
    const { resource } = declaration;
    const table = context.tables.get(declaration.table);
    if (!('column' in resource) || table === undefined) {
      continue;
    }
    const item = projectionItem(table, resource.column.expression);
    if (!('stored' in item)) {
      continue;
    }
    const ref = viewTableRef(table.table.viewRelation);
    const columns = index.get(ref) ?? new Map<string, string[]>();
    columns.set(item.stored, [...(columns.get(item.stored) ?? []), declaration.name]);
    index.set(ref, columns);
  }
  return index;
}

/**
 * The column declarations that can serve each stored item of a projection:
 * those bound to the projection's view table or to a table in its chain that
 * store the item's definition key. A column bound to a table that imports
 * the projection's table does not count.
 */
function itemColumns(
  table: ResourceTable,
  items: ProjectionItems,
  context: ResourceContext,
): { item: ResolvedProjectionItem & { stored: string }; columns: string[] }[] {
  const index = boundColumns(context);
  const chain: ReadonlyMap<string, readonly string[]>[] = [];
  for (
    let link: ViewRelationNode | undefined = table.table.viewRelation;
    link !== undefined;
    link = link.base
  ) {
    const bound = index.get(viewTableRef(link));
    if (bound !== undefined) {
      chain.push(bound);
    }
  }
  return allItems(items).flatMap((item) =>
    'stored' in item
      ? [{ item, columns: chain.flatMap((bound) => bound.get(item.stored) ?? []) }]
      : [],
  );
}

/**
 * For each item of a projection declaration that reads a stored column, the
 * column declarations that can serve it (see {@link itemColumns}). Empty for
 * a declaration of another kind or a projection that cannot be planned.
 */
export function projectionColumnDeclarations(
  declaration: DeclaredResource,
  context: ResourceContext,
): string[][] {
  const { resource } = declaration;
  const table = context.tables.get(declaration.table);
  if (!('projection' in resource) || table === undefined) {
    return [];
  }
  const items = projectionItems(declaration, resource.projection, context);
  if ('refused' in items) {
    return [];
  }
  return itemColumns(table, items, context).map(({ columns }) => columns);
}

/** Why a projection cannot be planned, or `undefined` when every item resolves. */
function projectionRefusal(
  declaration: DeclaredResource,
  projection: ProjectionResource,
  context: ResourceContext,
): string | undefined {
  const items = projectionItems(declaration, projection, context);
  if ('refused' in items) {
    return items.refused;
  }
  const table = context.tables.get(declaration.table)!;
  const missing = itemColumns(table, items, context).filter(({ columns }) => columns.length === 0);
  if (missing.length === 0) {
    return undefined;
  }
  const bound = viewTableRef(table.table.viewRelation);
  return missing
    .map(
      ({ item }) =>
        `no enabled column resource stores \`${item.text}\` on view table ${bound} or a table it imports or derives from`,
    )
    .join('; ');
}

/**
 * Returns whether ClickHouse can install `declaration`. Rollups are refused
 * when `derivedRollupShape` returns a refusal, and columns when their
 * expression cannot be planned on the view table. Projections are refused
 * when an item is not a row expression of the view table, or when no column
 * declaration on the view table or a table in its chain stores an item that
 * is not a physical column.
 */
export function clickhouseResourceSupport(
  declaration: DeclaredResource,
  context: ResourceContext,
): ResourceSupport {
  const { resource } = declaration;
  if ('column' in resource) {
    // Whether a projection reads the column decides only stored or indexed.
    const role = declaredColumnRole(declaration, resource.column, NO_PROJECTED_KEYS, context);
    return 'refused' in role ? { ok: false, reason: role.refused } : { ok: true };
  }
  if ('projection' in resource) {
    const refused = projectionRefusal(declaration, resource.projection, context);
    return refused === undefined ? { ok: true } : { ok: false, reason: refused };
  }
  const shape = derivedRollupShape(context, declaration.name, null);
  if (shape === undefined || 'refused' in shape) {
    return { ok: false, reason: (shape?.refused ?? ['the rollup has no shape']).join('; ') };
  }
  return { ok: true };
}

/**
 * Returns the physical columns that installation reads. Projection items
 * that read a stored column read no physical column.
 * Column expressions read their identifiers after view scalars expand.
 * Rollups read source columns; cascading rollups read their finer rollup.
 * Expects a declaration accepted by {@link clickhouseResourceSupport}.
 */
export function physicalColumnReads(
  declaration: DeclaredResource,
  context: ResourceContext,
): Set<string> {
  const names = new Set<string>();
  const { resource } = declaration;
  if ('projection' in resource) {
    const items = projectionItems(declaration, resource.projection, context);
    if ('refused' in items) {
      return names;
    }
    for (const item of allItems(items)) {
      if ('physical' in item) {
        names.add(item.physical);
      }
    }
    return names;
  }
  if ('column' in resource) {
    const role = declaredColumnRole(declaration, resource.column, NO_PROJECTED_KEYS, context);
    if ('physical' in role) {
      names.add(role.physical);
    } else if ('stored' in role) {
      identifierNames(role.stored, names);
    } else if ('indexed' in role) {
      identifierNames(role.indexed, names);
    }
    return names;
  }
  const shape = derivedRollupShape(context, declaration.name, null);
  if (shape === undefined || 'refused' in shape || !('table' in shape.shape.source)) {
    return names;
  }
  const { timestamp, dimensions, where, states } = shape.shape.definition;
  for (const node of [
    timestamp,
    ...dimensions.map(({ definition }) => definition),
    ...where,
    ...states.map(({ definition }) => definition),
  ]) {
    identifierNames(node, names);
  }
  return names;
}

/** Resource context, planning time, and databases used by a ClickHouse plan. */
export interface ClickHouseResourcePlanContext extends ResourceContext {
  /** Stores the planning time in epoch milliseconds. Rollup cutovers derive from this value. */
  nowMs: number;
  /** Default database used to qualify source table names without a database. */
  database: string;
  /** Maps each installed stable view to its current source table. */
  stableViews: ReadonlyMap<string, string>;
  /** Maps each qualified rollup target name to its comment. */
  targetComments: ReadonlyMap<string, string>;
  /** Maps each installed `__nm_*` column name to its comment. */
  columnComments: ReadonlyMap<string, string>;
}

/**
 * Describes a column, index, or projection produced by a table's declarations.
 * `installed` is true when the table already has the object named by `name`.
 */
interface PlannedObject {
  /** Names the declaration that produced the object for operator-facing output. */
  resource: string;
  /** Identifies the frame whose resources file declares the resource. */
  frameId: string;
  name: string;
  installed: boolean;
  /**
   * Indicates whether the existing parts contain the object. The value is
   * `false` for a new object or while its recorded `MATERIALIZE` mutation is
   * unfinished.
   */
  materialized: boolean;
}

interface PlannedColumn extends PlannedObject {
  /** Stores the column definition after its name: type, expression, and codec. */
  definition: string;
  expression: string;
  type: string;
}

interface PlannedIndex extends PlannedObject {
  /** Stores the index definition after its name: expression, type, and granularity. */
  definition: string;
  /** Stores the indexed expression as ClickHouse SQL. */
  expression: string;
  kind: IndexKind;
  /** Stores the index type in ClickHouse syntax, such as `bloom_filter(0.01)`. */
  type: string;
}

interface PlannedProjection extends PlannedObject {
  /** Stores the parenthesized projection query. */
  definition: string;
  orderBy: readonly string[];
  /** Lists the stored columns or records `all` for `SELECT *`. */
  columns: readonly string[] | 'all';
}

interface ResourceLayout {
  columns: PlannedColumn[];
  indexes: PlannedIndex[];
  projections: PlannedProjection[];
}

/** The steps that bring one table to its declarations, and the objects they change. */
export interface ClickHouseResourcePlan {
  steps: ResourceStep[];
  changes: ResourceChange[];
}

/**
 * Returns the steps and changed objects needed to bring `table` from
 * `installed` to `declared`. Existing objects that match their declarations
 * require no steps. Throws {@link UnsupportedResourceError} when a declaration
 * is unsupported.
 */
export function planClickHouseResources(
  table: string,
  declared: readonly DeclaredResource[],
  installed: InstalledResources,
  context: ClickHouseResourcePlanContext,
): ClickHouseResourcePlan {
  for (const declaration of declared) {
    const support = clickhouseResourceSupport(declaration, context);
    if (!support.ok) {
      throw new UnsupportedResourceError(declaration.name, support.reason);
    }
  }
  const accelerators = declared.filter((declaration) => !('rollup' in declaration.resource));
  const rollups = planClickHouseRollups(
    table,
    declared.filter((declaration) => 'rollup' in declaration.resource),
    installed,
    context,
  );
  const { columns, indexes, projections } = resourceLayout(accelerators, installed, context);
  const target = renderTable(table);
  const newColumns = columns.filter((column) => !column.installed);
  const newIndexes = indexes.filter((index) => !index.installed);
  const newProjections = projections.filter((projection) => !projection.installed);
  // Record ownership before creation so prune can remove an object after an
  // installation stops between these steps.
  const owned = (object: PlannedObject, resource: LedgerAccelerator): ResourceStep[] =>
    object.name.startsWith(INSTALLED_NAME_PREFIX)
      ? [{ resource: object.resource, ledger: ledgerChanges(table, [{ record: resource }]) }]
      : [];
  const recorded = (object: PlannedObject) => ({
    name: object.name,
    source: table,
    declaration: object.resource,
    frameId: object.frameId,
    createdAtMs: context.nowMs,
    retiredAtMs: null,
    retainUntilMs: null,
    materializedAtMs: null,
  });
  // An installed object the ledger records takes the owner of the entry that
  // now declares it, such as after its file moved.
  const recordedOwners = new Map<string, ResourceOwner | null>([
    ...[...installed.columns.values()].map(({ name, owner }) => [`column:${name}`, owner] as const),
    ...installed.indexes.map(({ name, owner }) => [`index:${name}`, owner] as const),
    ...installed.projections.map(({ name, owner }) => [`projection:${name}`, owner] as const),
  ]);
  const reowned = (kind: AcceleratorKind, object: PlannedObject): ResourceStep[] => {
    const recordedOwner = object.installed
      ? recordedOwners.get(`${kind}:${object.name}`)
      : undefined;
    if (
      recordedOwner === undefined ||
      recordedOwner === null ||
      (recordedOwner.declaration === object.resource && recordedOwner.frame_id === object.frameId)
    ) {
      return [];
    }
    return [
      {
        resource: object.resource,
        ledger: ledgerChanges(table, [
          { own: { name: object.name, declaration: object.resource, frameId: object.frameId } },
        ]),
      },
    ];
  };
  // A new object, or one whose recorded mutation did not finish, is written into existing parts.
  const materialize = (
    kind: AcceleratorKind,
    object: PlannedObject,
    description: string,
  ): ResourceStep[] => {
    if (object.materialized) {
      return [];
    }
    const { keyword, privilege } = MATERIALIZE[kind];
    return [
      {
        resource: object.resource,
        mutation: {
          sql: `ALTER TABLE ${target} MATERIALIZE ${keyword} ${quote(object.name)}`,
          description,
          grants: [{ privilege, table }],
        },
      },
      ...(object.name.startsWith(INSTALLED_NAME_PREFIX)
        ? [
            {
              resource: object.resource,
              ledger: ledgerChanges(table, [{ materialized: { name: object.name } }]),
            },
          ]
        : []),
    ];
  };
  // A column this deployment installs or records carries its owner as its comment.
  const commented = columns.filter(
    (column) =>
      column.name.startsWith(INSTALLED_NAME_PREFIX) &&
      (!column.installed || (recordedOwners.get(`column:${column.name}`) ?? null) !== null) &&
      context.columnComments.get(column.name) !== ownerComment(column),
  );
  const commentedNames = new Set(commented.map((column) => column.name));
  const change = (kind: AcceleratorKind, object: PlannedObject): ResourceChange[] => {
    const changed: ResourceChangeKind | null = !object.installed
      ? 'create'
      : !object.materialized
        ? 'resume'
        : reowned(kind, object).length > 0 || (kind === 'column' && commentedNames.has(object.name))
          ? 'update'
          : null;
    return changed === null
      ? []
      : [{ resource: object.resource, kind, name: object.name, change: changed }];
  };
  const changes = [
    ...columns.flatMap((column) => change('column', column)),
    ...indexes.flatMap((index) => change('index', index)),
    ...projections.flatMap((projection) => change('projection', projection)),
    ...rollups.changes,
  ];
  const steps: ResourceStep[] = [
    ...columns.flatMap((column) => reowned('column', column)),
    ...indexes.flatMap((index) => reowned('index', index)),
    ...projections.flatMap((projection) => reowned('projection', projection)),
    ...newColumns.flatMap((column): ResourceStep[] => [
      ...owned(column, {
        column: {
          ...recorded(column),
          expression: column.expression,
          type: column.type,
        },
      }),
      {
        resource: column.resource,
        metadata: {
          sql: `ALTER TABLE ${target} ADD COLUMN IF NOT EXISTS ${quote(column.name)} ${column.definition}`,
          description: `Adds the column ${column.name} to ${table}, storing \`${column.expression}\` for resource "${column.resource}".`,
          grants: [{ privilege: 'ALTER ADD COLUMN', table }],
        },
      },
    ]),
    ...newIndexes.flatMap((index): ResourceStep[] => [
      ...owned(index, {
        index: {
          ...recorded(index),
          expression: index.expression,
          type: index.type,
        },
      }),
      {
        resource: index.resource,
        metadata: {
          sql: `ALTER TABLE ${target} ADD INDEX IF NOT EXISTS ${quote(index.name)} ${index.definition}`,
          description: `Adds the ${index.kind} index ${index.name} on ${index.expression} to ${table} for resource "${index.resource}".`,
          grants: [{ privilege: 'ALTER ADD INDEX', table }],
        },
      },
    ]),
    ...newProjections.flatMap((projection): ResourceStep[] => [
      ...owned(projection, {
        projection: {
          ...recorded(projection),
          orderBy: projection.orderBy.map(quote),
          columns: projection.columns,
        },
      }),
      {
        resource: projection.resource,
        metadata: {
          sql: `ALTER TABLE ${target} ADD PROJECTION IF NOT EXISTS ${quote(projection.name)} ${projection.definition}`,
          description: `Adds the projection ${projection.name} to ${table}, sorted by ${projection.orderBy.join(', ')}, for resource "${projection.resource}".`,
          grants: [{ privilege: 'ALTER ADD PROJECTION', table }],
        },
      },
    ]),
    ...commented.map((column): ResourceStep => ({
      resource: column.resource,
      metadata: {
        sql: `ALTER TABLE ${target} COMMENT COLUMN ${quote(column.name)} ${quoteString(ownerComment(column))}`,
        description: `Records resource "${column.resource}" as the owner of the column ${column.name} on ${table}.`,
        grants: [{ privilege: 'ALTER COMMENT COLUMN', table }],
      },
    })),
    ...rollups.metadata,
    ...columns.flatMap((column) =>
      materialize(
        'column',
        column,
        `Writes the column ${column.name} into the existing parts of ${table}.`,
      ),
    ),
    ...indexes.flatMap((index) =>
      materialize(
        'index',
        index,
        `Builds the index ${index.name} for the existing parts of ${table}.`,
      ),
    ),
    ...projections.flatMap((projection) =>
      materialize(
        'projection',
        projection,
        `Builds the projection ${projection.name} for the existing parts of ${table}.`,
      ),
    ),
    ...rollups.backfills,
    ...rollups.swaps,
  ];
  return { steps, changes };
}

/**
 * The names of the `__nm_*` columns, indexes and projections that `declared`
 * resolves to on a table with `installed`, whether they are installed yet or
 * not. Pass it as the `keep` of {@link planClickHouseResourceRemoval}.
 */
export function clickhouseResourceNames(
  declared: readonly DeclaredResource[],
  installed: InstalledResources,
  context: ResourceContext,
): ReadonlySet<string> {
  const accelerators = declared.filter((declaration) => !('rollup' in declaration.resource));
  const { columns, indexes, projections } = resourceLayout(accelerators, installed, context);
  return new Set(
    [...columns, ...indexes, ...projections]
      .map((object) => object.name)
      .filter((name) => name.startsWith(INSTALLED_NAME_PREFIX)),
  );
}

/** The `MATERIALIZE` keyword of each accelerator kind and the privilege it needs. */
const MATERIALIZE = {
  column: { keyword: 'COLUMN', privilege: 'ALTER MATERIALIZE COLUMN' },
  index: { keyword: 'INDEX', privilege: 'ALTER MATERIALIZE INDEX' },
  projection: { keyword: 'PROJECTION', privilege: 'ALTER MATERIALIZE PROJECTION' },
} as const;

/** A `__nm_*` object of a physical table, by kind and name. */
export interface Accelerator {
  kind: AcceleratorKind;
  name: string;
  /** The column's comment; empty for an index or a projection. */
  comment: string;
}

/**
 * Returns the catalog query for `__nm_*` columns, indexes, and projections on
 * `table`. A bare table name uses `database`. The query includes objects that
 * discovery omits, such as duplicate columns for one expression.
 */
export function acceleratorsQuery(table: string, database: string): QueryObject {
  const qualified = qualifiedTable(table, database);
  const tableDatabase = databaseOf(qualified)!;
  const where = `database = {database:String} AND table = {table:String} AND startsWith(name, '${INSTALLED_NAME_PREFIX}')`;
  return {
    sql: [
      `SELECT 'column' AS kind, name, comment FROM system.columns WHERE ${where}`,
      `SELECT 'index' AS kind, name, '' AS comment FROM system.data_skipping_indices WHERE ${where}`,
      `SELECT 'projection' AS kind, name, '' AS comment FROM system.projections WHERE ${where}`,
    ].join('\nUNION ALL\n'),
    parameters: { database: tableDatabase, table: qualified.slice(tableDatabase.length + 1) },
  };
}

/**
 * Returns catalog-listed objects outside `keep`, ordered for removal:
 * projections, indexes, then columns. A column read by a remaining index or
 * projection in `installed` is omitted because ClickHouse cannot drop it.
 */
export function droppableAccelerators(
  installed: InstalledResources,
  present: readonly Accelerator[],
  keep: ReadonlySet<string>,
): Accelerator[] {
  const removable = (name: string) => name.startsWith(INSTALLED_NAME_PREFIX) && !keep.has(name);
  const read = new Set<string>();
  for (const index of installed.indexes) {
    if (!removable(index.name)) {
      identifierNames(index.expression, read);
    }
  }
  for (const projection of installed.projections) {
    if (removable(projection.name)) {
      continue;
    }
    if (projection.columns !== 'all') {
      for (const column of projection.columns) {
        read.add(column);
      }
    }
    for (const expression of projection.orderBy) {
      identifierNames(expression, read);
    }
  }
  const order: Record<AcceleratorKind, number> = { projection: 0, index: 1, column: 2 };
  return present
    .filter(({ kind, name }) => removable(name) && (kind !== 'column' || !read.has(name)))
    .sort((a, b) => order[a.kind] - order[b.kind]);
}

/**
 * Returns one drop mutation step for each object in `dropped`, in order.
 */
export function planClickHouseResourceRemoval(
  table: string,
  dropped: readonly Accelerator[],
): ResourceAction[] {
  const target = renderTable(table);
  const keyword = { column: 'COLUMN', index: 'INDEX', projection: 'PROJECTION' } as const;
  return dropped.map(({ kind, name }): ResourceAction => ({
    mutation: {
      sql: `ALTER TABLE ${target} DROP ${keyword[kind]} IF EXISTS ${quote(name)}`,
      description: `Drops the ${kind} ${name} from ${table}. No declaration uses this object.`,
      grants: [{ privilege: `ALTER DROP ${keyword[kind]}`, table }],
    },
  }));
}

/** Returns the stored columns and indexes required by the table's declarations. */
function resourceLayout(
  declared: readonly DeclaredResource[],
  installed: InstalledResources,
  context: ResourceContext,
): ResourceLayout {
  const projected = projectedKeys(declared, context);
  const columns = new Map<string, PlannedColumn>();
  const indexes = new Map<string, PlannedIndex>();
  const addIndex = (index: PlannedIndex) => {
    if (!indexes.has(index.name)) {
      indexes.set(index.name, index);
    }
  };
  for (const declaration of declared) {
    const { name, frameId, resource } = declaration;
    if (!('column' in resource)) {
      continue;
    }
    const origin = { resource: name, frameId };
    const { column } = resource;
    const role = declaredColumnRole(declaration, column, projected, context);
    if ('refused' in role) {
      throw new UnsupportedResourceError(name, role.refused);
    }
    if ('physical' in role) {
      addIndex(plannedIndex(origin, role.index, q.uncached.ident(role.physical), installed));
      continue;
    }
    if ('indexed' in role) {
      addIndex(plannedIndex(origin, role.index, role.indexed, installed));
      continue;
    }
    if (column.type === undefined) {
      throw new UnsupportedResourceError(
        name,
        `the stored column's type is neither declared nor inferred from \`${column.expression}\`.`,
      );
    }
    const key = definitionKey(role.stored, clickhouseDialect);
    const planned =
      columns.get(key) ?? plannedColumn(origin, column.type, role.stored, key, installed);
    columns.set(key, planned);
    if (column.index !== undefined) {
      addIndex(plannedIndex(origin, column.index, q.uncached.ident(planned.name), installed));
    }
  }
  const projections = new Map<string, PlannedProjection>();
  for (const declaration of declared) {
    const { name, frameId, resource } = declaration;
    if (!('projection' in resource)) {
      continue;
    }
    const items = projectionItems(declaration, resource.projection, context);
    if ('refused' in items) {
      throw new UnsupportedResourceError(name, items.refused);
    }
    // The table column that serves an item: a physical column, or the stored column of its expression.
    const itemColumn = (item: ResolvedProjectionItem): ProjectedColumn => {
      if ('physical' in item) {
        return { name: item.physical, stored: false };
      }
      const stored = columns.get(item.stored)?.name ?? installed.columns.get(item.stored)?.name;
      if (stored === undefined) {
        throw new UnsupportedResourceError(name, `\`${item.text}\` has no stored column`);
      }
      return { name: stored, stored: true };
    };
    const projection = plannedProjection({ resource: name, frameId }, items, itemColumn, installed);
    if (!projections.has(projection.name)) {
      projections.set(projection.name, projection);
    }
  }
  return {
    columns: [...columns.values()],
    indexes: [...indexes.values()],
    projections: [...projections.values()],
  };
}

/** Identifies the declaration that produced a planned object. */
type PlannedOrigin = Pick<PlannedObject, 'resource' | 'frameId'>;

function plannedColumn(
  origin: PlannedOrigin,
  type: string,
  node: QueryExpressionNode,
  key: string,
  installed: InstalledResources,
): PlannedColumn {
  const expression = clickhouseDialect.render(node).sql;
  // Named by the definition key, so two spellings of one expression share a column.
  const name = objectName(`${type} MATERIALIZED ${key} ${COLUMN_CODEC}`);
  // A column with the same key serves the declaration only when it holds the expression's values unchanged.
  const sameExpression = installed.columns.get(key);
  // A planned-name match identifies the installed column when ClickHouse
  // normalizes the stored expression, such as `nullif` to `nullIf`.
  const match =
    sameExpression?.exact === true
      ? sameExpression
      : [...installed.columns.values()].find((candidate) => candidate.name === name);
  return {
    ...origin,
    name: match?.name ?? name,
    installed: match !== undefined,
    materialized: match?.materialized ?? false,
    definition: `${type} MATERIALIZED ${expression} ${COLUMN_CODEC}`,
    expression,
    type,
  };
}

function plannedIndex(
  origin: PlannedOrigin,
  kind: IndexKind,
  expression: QueryExpressionNode,
  installed: InstalledResources,
): PlannedIndex {
  const { type, granularity } = INDEX_TYPES[kind];
  const sql = clickhouseDialect.render(expression).sql;
  const definition = `${sql} TYPE ${type}${granularity}`;
  // Named by the definition key, as a stored column is.
  const key = definitionKey(expression, clickhouseDialect);
  const name = objectName(`${key} TYPE ${type}${granularity}`);
  // A planned-name match identifies the index when ClickHouse normalizes its expression.
  const match = installed.indexes.find(
    (candidate) =>
      candidate.name === name ||
      (definitionKey(candidate.expression, clickhouseDialect) === key && candidate.type === type),
  );
  return {
    ...origin,
    name: match?.name ?? name,
    installed: match !== undefined,
    materialized: match?.materialized ?? false,
    definition,
    expression: sql,
    kind,
    type,
  };
}

/**
 * A projection that lists no `columns` stores every column and the declared
 * columns it orders by, since `SELECT *` leaves out materialized columns.
 */
function plannedProjection(
  origin: PlannedOrigin,
  items: ProjectionItems,
  column: (item: ResolvedProjectionItem) => ProjectedColumn,
  installed: InstalledResources,
): PlannedProjection {
  const ordered = items.orderBy.map(column);
  const orderBy = ordered.map(({ name }) => name);
  const columns = items.columns?.map((item) => column(item).name);
  const star = columns === undefined;
  const selected =
    columns === undefined
      ? unique(ordered.flatMap((item) => (item.stored ? [item.name] : [])))
      : unique([...columns, ...orderBy]);
  const select = [...(star ? ['*'] : []), ...selected.map(quote)];
  const definition = `(SELECT ${select.join(', ')} ORDER BY (${orderBy.map(quote).join(', ')}))`;
  // Named by the columns it stores and orders by, which are names rather than expressions.
  const name = objectName(stringify({ star, select: selected, order_by: orderBy }));
  const match = installed.projections.find((candidate) => candidate.name === name);
  return {
    ...origin,
    name,
    installed: match !== undefined,
    materialized: match?.materialized ?? false,
    definition,
    orderBy,
    columns: columns === undefined ? 'all' : unique(columns),
  };
}

/** The physical column a projection item names and whether a stored column holds it. */
interface ProjectedColumn {
  name: string;
  stored: boolean;
}

/** Returns the comment that records a planned object's owner. */
function ownerComment(object: PlannedOrigin): string {
  return resourceComment({ declaration: object.resource, frame_id: object.frameId });
}

/** `__nm_` and the first eight hex digits of the SHA-256 of `definition`. */
function objectName(definition: string): string {
  return `${INSTALLED_NAME_PREFIX}${bytesToHex(sha256(new TextEncoder().encode(definition))).slice(0, 8)}`;
}

function quote(name: string): string {
  return clickhouseDialect.render(q.uncached.ident(name)).sql;
}

/** Renders a table name and qualifies a bare name with the configured database. */
function renderTable(table: string): string {
  if (table.includes('`')) {
    return table;
  }
  return clickhouseDialect.render(q.uncached.ident(table.split('.'))).sql;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** Adds the identifiers read by `node` to `names`. */
function identifierNames(node: QueryNode | NodeRead, names: Set<string>): void {
  const read = NodeRead.from(node);
  if (read.is('identifier')) {
    const { body } = read.node;
    names.add(Array.isArray(body) ? body.join('.') : body);
    return;
  }
  for (const child of read.children()) {
    identifierNames(child, names);
  }
}
