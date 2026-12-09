import { EMPTY_STRING } from '@noemata/sql/query_literals.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { levelNames } from '@noemata/sql/compile/references.ts';
import { NOEMATA_TABLE_PREFIX } from '@noemata/app-config/config/db/db_config.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { quoteIdentifier } from '@noemata/clickhouse-sql/text.ts';
import type { DBQuery } from '@noemata/frames/shared/db/db_driver.ts';
import type {
  InstalledColumn,
  InstalledIndex,
  InstalledProjection,
  InstalledResources,
  InstalledRollup,
  InstalledRollupDefinition,
  InstalledRollupDimension,
  ResourceOwner,
  StoredColumnOwner,
} from '@noemata/db/resources/installed_resources.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryIdentifierNode,
  type QueryQueryExpressionNode,
  type QuerySortNode,
} from '@noemata/sql/query_node.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  acceleratorFields,
  databaseOf,
  type AcceleratorKind,
  type LedgerAccelerator,
  ledgerAccelerators,
  ledgerRollups,
  type LedgerRollup,
  type MaterializedResourceBase,
  type TableLedger,
} from './resources/resource_ledger.ts';
import type { ResourceLedgerReader } from './resources/resource_ledger_store.ts';
import { storedValueDrift } from './resources/stored_value_drift.ts';

/** Timeout for one catalog lookup of one table. */
const DISCOVER_TIMEOUT_MS = 2000;

/** The skip-index types whose columns a narrowing predicate may not read: every name the text index type has carried. */
const TEXT_INDEX_TYPES: ReadonlySet<string> = new Set(['text', 'full_text', 'inverted']);

/** Catalog values for one table resource. */
interface CatalogRow {
  kind: 'column' | 'index' | 'projection' | 'rollup' | 'rollup_column';
  /** The database of the table, or of a rollup target. */
  database: string;
  /** The table the resource belongs to; empty for a rollup target. */
  table: string;
  /** The connection's database, in which a bare table name resolves. */
  current: string;
  name: string;
  /** A column's type, or an index's type name such as `text`. */
  type: string;
  /** A column's default kind such as `MATERIALIZED`, or an index's full type. */
  detail: string;
  /** A column's default expression, an index's expression, or a projection's query. */
  expression: string;
}

/** Reads the rows of one catalog query. */
export type CatalogRead = <T>(query: QueryObject) => Promise<T[]>;

/**
 * A {@link CatalogRead} through the engine's `query`, as a schema lookup with
 * a timeout. The answer outlives any one caller, so the lookup owns its own
 * lifetime.
 */
export function engineCatalogRead(query: DBQuery): CatalogRead {
  const options = {
    kind: 'schema',
    signal: new AbortController().signal,
    timeout: { ms: DISCOVER_TIMEOUT_MS, onTimeout: 'reject' },
  } as const;
  return <T>(object: QueryObject) => query<T>(object, options);
}

export interface DiscoverClickHouseResourcesOptions {
  /** The physical tables; a `db.table` name reads that database, a bare name the connection's. */
  tables: readonly string[];
  read: CatalogRead;
  logger: Logger;
  /** Deployment database for rollup targets. */
  deployment: string;
  /** Ledger entries for rollups over `tables`. */
  ledger: ResourceLedgerReader;
  /** Cancels the ledger read. */
  signal: AbortSignal;
}

/**
 * The resources ClickHouse's catalog lists for each of `tables`, in order:
 * the table's `MATERIALIZED` columns keyed by the structural key of their
 * expression, its skip indexes, its normal projections, text-indexed columns
 * as `unnarrowable`, rollups whose targets exist, and the physical column
 * names in `physicalColumns`. One catalog query and one ledger read cover all
 * requested tables. The function logs and omits rollups with unreadable
 * expressions.
 */
export async function discoverClickHouseResources(
  options: DiscoverClickHouseResourcesOptions,
): Promise<InstalledResources[]> {
  const { tables, read, logger, deployment } = options;
  const [rows, ledgers] = await Promise.all([
    read<CatalogRow>(
      catalogQuery(
        tables.map((table, index) => catalogScope(table, index)),
        deployment,
      ),
    ),
    options.ledger.read(tables, options.signal),
  ]);
  return Promise.all(
    tables.map((table, index) =>
      tableResources(table, rowsOf(table, rows), ledgers[index]!, read, logger),
    ),
  );
}

/** Returns catalog rows for `table` and all rollup targets. */
function rowsOf(table: string, rows: readonly CatalogRow[]): CatalogRow[] {
  const { database, name } = splitTable(table);
  return rows.filter(
    (row) =>
      row.kind === 'rollup' ||
      row.kind === 'rollup_column' ||
      (row.database === (database ?? row.current) && row.table === name),
  );
}

/** The resources of `table` from its catalog `rows` and its `ledger`. */
async function tableResources(
  table: string,
  rows: readonly CatalogRow[],
  ledger: TableLedger,
  read: CatalogRead,
  logger: Logger,
): Promise<InstalledResources> {
  const unreadable = (kind: string, name: string, text: string) =>
    logger.warn(`[resources] Unreadable ${kind} "${name}" on "${table}": ${text}`);
  const recorded = new Map(
    ledgerAccelerators(ledger).map((accelerator) => {
      const { kind, fields } = acceleratorFields(accelerator);
      return [`${kind}:${fields.name}`, accelerator];
    }),
  );
  const recordedAccelerator = (kind: AcceleratorKind, name: string) =>
    recorded.get(`${kind}:${name}`);
  const recordedAs = (kind: AcceleratorKind, name: string) => {
    const accelerator = recordedAccelerator(kind, name);
    return accelerator === undefined ? undefined : acceleratorFields(accelerator).fields;
  };
  // An object the ledger does not record, such as one the exporter created, is not re-materialized.
  const materialized = (kind: AcceleratorKind, name: string) => {
    const accelerator = recordedAs(kind, name);
    return accelerator === undefined || accelerator.materializedAtMs !== null;
  };

  const physicalColumns = new Set<string>();
  const columnTypes = new Map<string, string>();
  const stored: { row: CatalogRow; expression: QueryExpressionNode; type?: string }[] = [];
  const indexes: InstalledIndex[] = [];
  const unnarrowable = new Set<string>();
  const projections: InstalledProjection[] = [];
  const rollupTables = new Set<string>();
  for (const row of rows) {
    switch (row.kind) {
      case 'column': {
        physicalColumns.add(row.name);
        columnTypes.set(row.name, row.type);
        if (row.detail !== 'MATERIALIZED') {
          break;
        }
        const expression = readExpression(row.expression);
        if (expression === undefined) {
          unreadable('column expression', row.name, row.expression);
          break;
        }
        stored.push({ row, expression });
        break;
      }
      case 'index': {
        const expression = readExpression(row.expression);
        if (expression === undefined) {
          unreadable('index expression', row.name, row.expression);
          break;
        }
        indexes.push({
          name: row.name,
          expression,
          type: row.detail,
          owner: ownerOf(recordedAs('index', row.name)),
          materialized: materialized('index', row.name),
        });
        if (TEXT_INDEX_TYPES.has(row.type)) {
          for (const column of references(expression)!) {
            unnarrowable.add(column);
          }
        }
        break;
      }
      case 'projection': {
        const projection = readProjection(row.name, row.expression);
        if (projection === undefined) {
          unreadable('projection', row.name, row.expression);
          break;
        }
        projections.push({
          ...projection,
          owner: ownerOf(recordedAs('projection', row.name)),
          materialized: materialized('projection', row.name),
        });
        break;
      }
      case 'rollup_column':
        break;
      case 'rollup':
        // Ledger entries name their objects qualified with the database.
        rollupTables.add(`${row.database}.${row.name}`);
        break;
    }
  }

  // A map subscript has the map's value type; `DESCRIBE` reads the type of
  // any other stored expression, in the same round trip as the ledger.
  for (const entry of stored) {
    entry.type = subscriptType(NodeRead.of(entry.expression), columnTypes);
  }
  const described = stored.filter((entry) => entry.type === undefined);
  const describedTypes = await describeExpressionTypes(
    table,
    described.map(({ expression }) => expression),
    read,
  ).catch((error: unknown) => {
    logger.warn(error as Error, `[resources] Unreadable stored expression types on "${table}"`);
    return null;
  });
  const rollups = installedRollups(
    table,
    ledgerRollups(ledger).filter((entry) => rollupTables.has(entry.name)),
    rows,
    logger,
  );
  for (const [i, entry] of described.entries()) {
    entry.type = describedTypes?.[i];
  }

  const columns = new Map<string, InstalledColumn>();
  // Rank exact, active columns above other columns.
  const rank = (column: InstalledColumn) => (column.exact ? 2 : 0) + (column.retired ? 0 : 1);
  for (const { row, expression, type } of stored) {
    const column: InstalledColumn = {
      name: row.name,
      expression,
      type: row.type,
      exact: type !== undefined && withoutLowCardinality(type) === withoutLowCardinality(row.type),
      substitutable: storedValueDrift(clickhouseDialect.render(expression).sql) === undefined,
      scoped: scopedColumn(expression, row.type, columnTypes),
      retired: (recordedAs('column', row.name)?.retiredAtMs ?? null) !== null,
      owner: columnOwnerOf(recordedAccelerator('column', row.name)),
      materialized: materialized('column', row.name),
    };
    const key = definitionKey(expression, clickhouseDialect);
    const previous = columns.get(key);
    if (previous === undefined || rank(column) > rank(previous)) {
      columns.set(key, column);
    }
  }

  return { columns, indexes, projections, rollups, unnarrowable, physicalColumns };
}

/**
 * The branch of a column whose expression is `if(condition, branch, default)`
 * and whose branch values have the stored column's type, or `null` for any
 * other expression.
 */
function scopedColumn(
  expression: QueryExpressionNode,
  type: string,
  columnTypes: ReadonlyMap<string, string>,
): InstalledColumn['scoped'] {
  const node = NodeRead.of(expression).view();
  if (!node.is('case') || node.optional('operand') !== undefined) {
    return null;
  }
  const { branches } = node.node.body;
  if (branches.length !== 1) {
    return null;
  }
  const { when, then } = branches[0]!;
  const branch = NodeRead.of(then, node.environment);
  const branchType = subscriptType(branch.view(), columnTypes);
  return branchType !== undefined &&
    withoutLowCardinality(branchType) === withoutLowCardinality(type)
    ? { condition: NodeRead.of(when, node.environment).wrapped(), expression: branch.wrapped() }
    : null;
}

/** The owner the ledger records for an accelerator, or `null` for one it does not record. */
function ownerOf(accelerator: MaterializedResourceBase | undefined): ResourceOwner | null {
  return accelerator === undefined
    ? null
    : { declaration: accelerator.declaration, frame_id: accelerator.frameId };
}

/** The owner and expression the ledger records for a stored column, or `null` for a column it does not record. */
function columnOwnerOf(accelerator: LedgerAccelerator | undefined): StoredColumnOwner | null {
  if (accelerator === undefined || !('column' in accelerator)) {
    return null;
  }
  const { column } = accelerator;
  return {
    declaration: column.declaration,
    frame_id: column.frameId,
    expression: clickhouseDialect.parseExpressionOrRaw(q.uncached, column.expression),
  };
}

/**
 * Converts ledger entries into installed rollups for `table`.
 */
function installedRollups(
  table: string,
  entries: readonly LedgerRollup[],
  rows: readonly CatalogRow[],
  logger: Logger,
): InstalledRollup[] {
  const rollups: InstalledRollup[] = [];
  for (const entry of entries) {
    const dimensions: InstalledRollupDimension[] = [];
    for (const dimension of entry.shape.dimensions) {
      const expression = readExpression(dimension.sql);
      if (expression !== undefined) {
        dimensions.push({ name: dimension.name, expression });
      }
    }
    if (dimensions.length < entry.shape.dimensions.length) {
      logger.warn(`[resources] Unreadable dimensions of rollup "${entry.name}" on "${table}"`);
      continue;
    }
    const definition = readDefinition(entry, table, logger);
    if (definition === null) {
      continue;
    }
    rollups.push({
      table: entry.name,
      name: entry.shape.stable,
      hash: entry.hash.slice(0, 8),
      grainMs: entry.shape.grainMs,
      nullableColumns: new Set(
        rows
          .filter(
            (row) =>
              row.kind === 'rollup_column' &&
              `${row.database}.${row.table}` === entry.name &&
              row.type.includes('Nullable('),
          )
          .map((row) => row.name),
      ),
      dimensions,
      measures: new Set(entry.shape.measures),
      from: entry.shape.from === null ? null : entry.shape.from.slice(0, 8),
      ready: entry.readyAtMs !== null,
      retired: entry.state === 'retired',
      covered:
        entry.covered === null
          ? null
          : { fromMs: entry.covered.fromMs, toMs: Number.POSITIVE_INFINITY },
      retentionMs: entry.shape.retentionMs,
      definition,
      owner: { declaration: entry.declaration, frame_id: entry.frameId },
    });
  }
  return rollups;
}

/**
 * Parses the rollup's recorded definition into expression nodes. Returns
 * `null` when parsing fails.
 */
function readDefinition(
  entry: LedgerRollup,
  table: string,
  logger: Logger,
): InstalledRollupDefinition | null {
  const recorded = entry.shape.definition;
  // TODO(parse-once): parses the recorded SQL on each discovery, through the dialect's expression cache.
  const timestamp = readExpression(recorded.timestamp);
  const dimensions = recorded.dimensions.map(({ name, sql }) => ({
    name,
    definition: readExpression(sql),
  }));
  const where = recorded.where.map(readExpression);
  const states = recorded.states.map(({ name, sql, merge }) => ({
    name,
    definition: readExpression(sql),
    merge,
  }));
  if (
    timestamp === undefined ||
    where.some((conjunct) => conjunct === undefined) ||
    [...dimensions, ...states].some(({ definition }) => definition === undefined)
  ) {
    logger.warn(`[resources] Unreadable definitions of rollup "${entry.name}" on "${table}"`);
    return null;
  }
  return {
    timestamp,
    dimensions: dimensions.map(({ name, definition }) => ({ name, definition: definition! })),
    where: where.map((conjunct) => conjunct!),
    states: states.map(({ name, definition, merge }) => ({ name, definition: definition!, merge })),
  };
}

function tableIdentifier(table: string): QueryIdentifierNode {
  const { database, name } = splitTable(table);
  return q.uncached.ident(database === null ? name : [database, name]);
}

/** The name and type of a table column. */
export interface TableColumnType {
  name: string;
  type: string;
}

/**
 * The type ClickHouse gives each of `expressions` over `table`'s rows, in
 * order, read with one `DESCRIBE` of a select that aliases them. A list of
 * columns for `table` reads the `null` table function with those columns in
 * place of a table.
 */
export async function describeExpressionTypes(
  table: string | readonly TableColumnType[],
  expressions: readonly QueryExpressionNode[],
  read: CatalogRead,
): Promise<string[]> {
  if (expressions.length === 0) {
    return [];
  }
  const alias = (i: number) => `__nm_expression_${i}`;
  const from =
    typeof table === 'string'
      ? tableIdentifier(table)
      : q.uncached.tableFunction('null', [
          q.uncached.string(
            table.map(({ name, type }) => `${quoteIdentifier(name)} ${type}`).join(', '),
          ),
        ]);
  const select = clickhouseDialect.render(
    q.uncached.select({
      items: expressions.map((expression, i) =>
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(expression),
          q.uncached.unqualifiedIdentifier(alias(i)),
        ),
      ),
      from,
    }),
  );
  const rows = await read<{ name: string; type: string }>({
    sql: `DESCRIBE (${select.sql})`,
    parameters: select.parameters,
  });
  const types = new Map(rows.map((row) => [row.name, row.type]));
  return expressions.map((_, i) => types.get(alias(i)) ?? '');
}

/**
 * The type of `expression` when it subscripts a column whose type in
 * `columnTypes` is a map: the map's value type. `undefined` for any other
 * expression.
 */
function subscriptType(
  expression: NodeRead,
  columnTypes: ReadonlyMap<string, string>,
): string | undefined {
  if (!expression.is('subscript')) {
    return undefined;
  }
  const operand = expression.field('expression');
  if (!operand.is('identifier') || typeof operand.node.body !== 'string') {
    return undefined;
  }
  const type = columnTypes.get(operand.node.body);
  return type === undefined ? undefined : mapValueType(type);
}

/** The value type of a `Map(K, V)` type, or `undefined` for any other type. */
function mapValueType(type: string): string | undefined {
  const match = /^Map\((.*)\)$/.exec(type);
  if (match === null) {
    return undefined;
  }
  const inner = match[1]!;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    if (quoted) {
      if (char === '\\') {
        i++;
      } else if (char === "'") {
        quoted = false;
      }
    } else if (char === "'") {
      quoted = true;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
    } else if (char === ',' && depth === 0) {
      return inner.slice(i + 1).trim();
    }
  }
  return undefined;
}

/** `type` without a `LowCardinality` wrapper, which changes storage and not values. */
function withoutLowCardinality(type: string): string {
  const match = /^LowCardinality\((.*)\)$/.exec(type);
  return match === null ? type : match[1]!;
}

function references(expression: QueryExpressionNode): ReadonlySet<string> | undefined {
  return levelNames(expression, clickhouseDialect.context);
}

/** `sql` parsed as an expression, or `undefined` when the dialect cannot name the columns it reads. */
function readExpression(sql: string): QueryExpressionNode | undefined {
  const expression = clickhouseDialect.parseExpressionOrRaw(q.uncached, sql);
  return references(expression) === undefined ? undefined : expression;
}

/**
 * A projection's stored columns and sort order. A `SELECT *` projection
 * stores every ordinary column. Any other projection stores the physical
 * columns its items reference: an item `m['k'] AS x` stores the whole map `m`.
 */
function readProjection(
  name: string,
  query: string,
): Omit<InstalledProjection, 'owner' | 'materialized'> | undefined {
  const statement = NodeRead.of(clickhouseDialect.parseOrRaw(q.uncached, query));
  if (!statement.is('select')) {
    return undefined;
  }
  let columns: Set<string> | 'all' = new Set();
  for (const item of statement.list('items')) {
    if (item.is('select_star')) {
      columns = 'all';
      break;
    }
    const read = levelNames(item.node, clickhouseDialect.context, item.environment);
    if (read === undefined) {
      return undefined;
    }
    for (const column of read) {
      columns.add(column);
    }
  }
  // The query's ORDER BY, rather than `system.projections.sorting_key`, which
  // lists a column whose name has a dot unquoted.
  const sorts = statement.list('order_by');
  if (sorts.some((sort) => sort.is('syntax'))) {
    return undefined;
  }
  const orderBy = sorts.map((sort) =>
    (sort as NodeRead<QuerySortNode>).field('expression').wrapped(),
  );
  if (orderBy.some((expression) => references(expression) === undefined)) {
    return undefined;
  }
  return { name, columns, orderBy };
}

/** The database of a `db.table` name, `null` for a bare name, and the name without it. */
function splitTable(table: string): { database: string | null; name: string } {
  const database = databaseOf(table);
  return { database, name: database === null ? table : table.slice(database.length + 1) };
}

/** The database and table a catalog lookup reads, as expressions. */
interface CatalogScope {
  /** The table's database: a bound name, or `currentDatabase()` for a bare table name. */
  database: QueryExpressionNode;
  /** The table's name without its database, bound as a parameter. */
  table: QueryExpressionNode;
}

/** The scope of the `index`th table, whose parts are bound as parameters suffixed with `index`. */
function catalogScope(table: string, index: number): CatalogScope {
  const { database, name } = splitTable(table);
  return {
    database:
      database === null
        ? q.uncached.call('currentDatabase')
        : q.uncached.param(`database_${index}`, database, 'string'),
    table: q.uncached.param(`table_${index}`, name, 'string'),
  };
}

const EQUAL = { equal: {} } as const;
const AND = { and: {} } as const;
const OR = { or: {} } as const;

/** `expressions` joined by `operator`. */
function joined(
  expressions: readonly QueryExpressionNode[],
  operator: typeof AND | typeof OR,
): QueryExpressionNode {
  return expressions.reduce((left, right) => q.uncached.binary(left, operator, right));
}

/** Builds a system-table filter for any of `scopes` and additional conditions. */
function scoped(
  scopes: readonly CatalogScope[],
  also: readonly QueryExpressionNode[] = [],
): QueryExpressionNode {
  const tables = scopes.map((scope) =>
    joined(
      [
        q.uncached.binary(q.uncached.ident('database'), EQUAL, scope.database),
        q.uncached.binary(q.uncached.ident('table'), EQUAL, scope.table),
      ],
      AND,
    ),
  );
  return joined([joined(tables, OR), ...also], AND);
}

/** `name` of a system table, such as `columns` for `system.columns`. */
function system(name: string): QueryIdentifierNode {
  return q.uncached.ident(['system', name]);
}

function columns(...names: string[]) {
  return names.map((name) => q.uncached.selectItem(q.uncached.ident(name)));
}

/**
 * Builds one catalog query for the resources of the tables of `scopes` and the
 * rollup targets in `deployment`. Each row includes its database and table.
 */
function catalogQuery(scopes: readonly CatalogScope[], deployment: string): QueryObject {
  const current = q.uncached.aliasedSelectItem(
    q.uncached.selectItem(q.uncached.call('currentDatabase')),
    q.uncached.unqualifiedIdentifier('current'),
  );
  const owner = [...columns('database', 'table'), current];
  const selects = [
    q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.string('column')),
          q.uncached.unqualifiedIdentifier('kind'),
        ),
        ...columns('name', 'type'),
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('default_kind')),
          q.uncached.unqualifiedIdentifier('detail'),
        ),
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('default_expression')),
          q.uncached.unqualifiedIdentifier('expression'),
        ),
        ...owner,
      ],
      from: system('columns'),
      where: scoped(scopes),
    }),
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.string('index')),
        ...columns('name', 'type', 'type_full', 'expr'),
        ...owner,
      ],
      from: system('data_skipping_indices'),
      where: scoped(scopes),
    }),
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.string('projection')),
        ...columns('name'),
        q.uncached.selectItem(EMPTY_STRING),
        q.uncached.selectItem(EMPTY_STRING),
        ...columns('query'),
        ...owner,
      ],
      from: system('projections'),
      where: scoped(scopes, [
        q.uncached.binary(q.uncached.ident('type'), EQUAL, q.uncached.string('Normal')),
      ]),
    }),
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.string('rollup')),
        ...columns('name'),
        q.uncached.selectItem(EMPTY_STRING),
        q.uncached.selectItem(EMPTY_STRING),
        q.uncached.selectItem(EMPTY_STRING),
        ...columns('database'),
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(EMPTY_STRING),
          q.uncached.unqualifiedIdentifier('table'),
        ),
        current,
      ],
      from: system('tables'),
      where: joined(
        [
          q.uncached.binary(q.uncached.ident('database'), EQUAL, q.uncached.string(deployment)),
          q.uncached.call('startsWith', [
            q.uncached.ident('name'),
            q.uncached.string(`${NOEMATA_TABLE_PREFIX}_rollup_`),
          ]),
        ],
        AND,
      ),
    }),
  ];
  selects.push(
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.string('rollup_column')),
        ...columns('name', 'type'),
        q.uncached.selectItem(EMPTY_STRING),
        q.uncached.selectItem(EMPTY_STRING),
        ...owner,
      ],
      from: system('columns'),
      where: joined(
        [
          q.uncached.binary(q.uncached.ident('database'), EQUAL, q.uncached.string(deployment)),
          q.uncached.call('startsWith', [
            q.uncached.ident('table'),
            q.uncached.string(`${NOEMATA_TABLE_PREFIX}_rollup_`),
          ]),
          q.uncached.call('position', [q.uncached.ident('type'), q.uncached.string('Nullable(')]),
        ],
        AND,
      ),
    }),
  );
  const [first, ...rest] = selects;
  return clickhouseDialect.render(
    rest.reduce<QueryQueryExpressionNode>(
      (left, right) =>
        q.uncached.setOperation({ left, operator: { union: {} }, quantifier: { all: {} }, right }),
      first!,
    ),
  );
}
