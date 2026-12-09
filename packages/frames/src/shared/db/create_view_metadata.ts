import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { EMPTY_STRING } from '@noemata/sql/query_literals.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { coalesceByKey } from '@noemata/std/coalesce_by_key.ts';
import { stringify } from '@noemata/std/stringify.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { q } from '@noemata/sql/query_node.ts';
import type {
  QueryExpressionNode,
  QueryNode,
  QuerySelectItemNode,
  QueryTableNode,
} from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  METRIC_AUTOCOMPLETE_DURATION,
  withActiveSpan,
  getMeter,
  METER_SCOPE_DB,
} from '@noemata/telemetry';
import { ATTR_NOEMATA_AUTOCOMPLETE_OPERATION } from '@noemata/telemetry/semconv';
import { tableRelation } from '@noemata/sql/compile/assembly.ts';
import {
  collapseToAncestors,
  collapseToDescendants,
} from '../view/model/collapse_derived_tables.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { createSeriesChecker } from './check_series.ts';
import type { DBDriver } from './db_driver.ts';
import type { DBEngine } from './db_engine.ts';
import type { ViewCompiler } from './view_compiler.ts';
import type {
  DBViewLookups,
  DBViewMetadata,
  MultiValueLookupOptions,
  ValueLookupOptions,
} from './db_view_metadata.ts';
import type { QueryOptions } from './query_options.ts';
import { embedAndComplete } from './query_text_completion.ts';
import type { TableColumnProbe } from './table_column_probe.ts';
import { windowMacro } from './window_macro.ts';

const AUTOCOMPLETE_LIMIT = 100;

// Substring value expansion (the frame-catalog path) scans a column with no
// usable index, so even a well-time-bounded lookup runs ~100-200ms and slower
// under concurrency. 100ms truncated most lookups to empty; 1s leaves headroom
// while still degrading gracefully on a busy server.
const DEFAULT_VALUE_TIMEOUT_MS = 1000;
const DESCRIBE_TIMEOUT_MS = 500;
// `check` asks the analyzer to resolve every scalar expression over a
// possibly very wide table, and its timeout is an *error* rather than a
// truncated answer, so it gets far more headroom than the per-keystroke
// suggestion path. A validation sweep fires one of these per table of every
// view it checks, against a server it shares: at 2 s the overruns were
// marginal (a few ms to ~200 ms over) and reported healthy views as broken.
const TABLE_CHECK_TIMEOUT_MS = 10_000;

const autocompleteDuration = getMeter(METER_SCOPE_DB).histogram(METRIC_AUTOCOMPLETE_DURATION, {
  description: 'Autocomplete operation duration',
  unit: 's',
});

/**
 * Wrap a metadata method with a span and a duration metric. The underlying
 * `engine.query` spans nest beneath the returned span.
 */
function instrumentAutocomplete<TArgs extends unknown[], TResult>(
  operation: string,
  fn: (...args: TArgs) => Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  return (...args: TArgs) =>
    withActiveSpan(
      `autocomplete.${operation}`,
      { scope: METER_SCOPE_DB, attributes: { [ATTR_NOEMATA_AUTOCOMPLETE_OPERATION]: operation } },
      () => {
        const startedAt = performance.now();
        return fn(...args).finally(() => {
          autocompleteDuration.record((performance.now() - startedAt) / 1000, {
            [ATTR_NOEMATA_AUTOCOMPLETE_OPERATION]: operation,
          });
        });
      },
    );
}

interface ColumnRow {
  name: string;
  type: string;
}

/** What the metadata lookups read from the driver: its dialect, and how it spells the lookups. */
type ViewMetadataDriver = Pick<DBDriver, 'queryDialect' | 'lookups'>;

export interface CreateViewMetadataOptions {
  engine: DBEngine;
  driver: ViewMetadataDriver;
  /**
   * The compiler of the lookups' queries. The adapter calls `compile` with
   * no context and the table schema lookups.
   */
  compiler: Pick<ViewCompiler, 'compile' | 'compileTableSchema' | 'tableSchemaShape'>;
  /** The view instance to complete against, which every lookup compiles against. */
  instance: ViewInstanceNode;
  logger: Logger;
  /**
   * This adapter's default timeout in ms for value lookups, which a call's own
   * `timeoutMs` overrides. Default: 1000ms.
   */
  valueTimeoutMs?: number;
  /**
   * The physical-table column probe backing {@link DBViewMetadata.columnNames}.
   *
   * Required, not defaulted: a default would let a call site quietly take a
   * private cache and re-pay a round trip per adapter, with nothing failing.
   * Pass the engine's, or `createTableColumnProbe` when you own the lifetime.
   */
  tableColumns: TableColumnProbe;
}

/** Creates completion, column, value, and validation lookups for a database view. */
export function createViewMetadata({
  engine,
  driver,
  logger,
  valueTimeoutMs = DEFAULT_VALUE_TIMEOUT_MS,
  compiler,
  instance,
  tableColumns,
}: CreateViewMetadataOptions): DBViewMetadata {
  const { queryDialect: dialect, lookups } = driver;
  const view = instance.lowered;
  const tableNames = [...view.relations.keys()];

  /**
   * Wrap an inner row-source fragment in `SELECT DISTINCT ... LIMIT` and
   * execute with a short `partial` timeout so rows come back quickly on
   * large tables.
   */
  async function selectDistinct<TRow>(
    inner: QueryFragment,
    opts: { signal: AbortSignal; timeoutMs?: number; limit?: number },
  ): Promise<TRow[]> {
    const fragment = typeof inner === 'string' ? { sql: inner, parameters: {} } : { ...inner };
    return engine.query<TRow>(
      {
        sql: `SELECT DISTINCT * FROM (${fragment.sql}) LIMIT ${opts.limit ?? AUTOCOMPLETE_LIMIT}`,
        parameters: fragment.parameters,
      },
      {
        kind: 'autocomplete',
        signal: opts.signal,
        timeout: { ms: opts.timeoutMs ?? valueTimeoutMs, onTimeout: 'partial' },
        // Must match the schema probe — see `QueryOptions.allColumns`.
        allColumns: true,
      },
    );
  }

  /**
   * Run `runOne` against each table in parallel. Swallows missing-table
   * errors (logging once per table) so a frame that references tables not
   * present on this instance still produces partial results. Any other
   * rejection is re-thrown — a single error directly, multiple as an
   * `AggregateError`.
   */
  async function runPerTable<TRow>(
    tables: string[],
    runOne: (table: string) => Promise<TRow[]>,
  ): Promise<TRow[][]> {
    const results = await Promise.allSettled(tables.map((t) => runOne(t)));
    const rows: TRow[][] = [];
    const fatal: unknown[] = [];
    const fatalTables: string[] = [];
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      const table = tables[i];
      if (result.status === 'fulfilled') {
        rows.push(result.value);
        continue;
      }
      if (lookups.isTableNotFound(result.reason)) {
        logger.warn(result.reason as Error, `[autocomplete] Skipping unknown table "${table}"`);
        continue;
      }
      fatal.push(result.reason);
      fatalTables.push(table);
    }
    if (fatal.length === 1) {
      throw fatal[0];
    }
    if (fatal.length > 1) {
      throw new AggregateError(fatal, `Autocomplete failed for tables: ${fatalTables.join(', ')}`);
    }
    return rows;
  }

  /**
   * Describes the alias's columns and row scalars for typed completion. A
   * declared table's columns and their types come from its declaration. The
   * database is asked only for the types of the table's row scalars, and not
   * at all for a declared table without row scalars.
   */
  const describeProjection = async (
    tableName: string,
    options: QueryOptions,
  ): Promise<ColumnRow[]> => {
    const { declaredColumns, scalarNames } = compiler.tableSchemaShape(instance, tableName);
    const describe = (): Promise<ColumnRow[]> =>
      engine.query<ColumnRow>(
        lookups.describe(compiler.compileTableSchema(instance, tableName)),
        options,
      );
    if (declaredColumns === undefined) {
      return describe();
    }
    const scalars = new Set(scalarNames);
    const rows: ColumnRow[] = [];
    for (const [name, type] of declaredColumns) {
      if (!scalars.has(name)) {
        rows.push({ name, type });
      }
    }
    if (scalars.size === 0) {
      return rows;
    }
    for (const row of await describe()) {
      if (scalars.has(row.name)) {
        rows.push(row);
      }
    }
    return rows;
  };

  const columnNamesFn: DBViewMetadata['columnNames'] = async (tableName, { signal }) => {
    const { table, relation, declaredColumns, scalarNames } = compiler.tableSchemaShape(
      instance,
      tableName,
    );
    if (declaredColumns !== undefined) {
      return new Set([...declaredColumns.keys(), ...scalarNames]);
    }
    const columns = await tableColumns.columns({ table, relation }, signal);
    return scalarNames.length === 0 ? columns : new Set([...columns, ...scalarNames]);
  };

  const checkTableFn: DBViewMetadata['check'] = async (tableName, checkOpts) => {
    const statement = lookups.describe(compiler.compileTableSchema(instance, tableName));
    if (checkOpts.checks === undefined) {
      await engine.query(statement, tableCheckOptions(checkOpts.signal));
      return;
    }
    // The statement binds only the values it references, so it keys the same
    // from every route that compiles to it.
    const key = stringify(statement);
    const { checks } = checkOpts;
    let pending = checks.get(key);
    if (pending === undefined) {
      pending = engine.query(statement, tableCheckOptions(checkOpts.signal)).then(
        () => undefined,
        (error: unknown) => {
          // A failed check is not an answer: the next route asks again.
          checks.delete(key);
          throw error;
        },
      );
      checks.set(key, pending);
    }
    await pending;
  };

  /**
   * Build a row source that projects `items` from the user's expanded query
   * and applies `where`: the compiled query as a derived table. Parameter
   * collisions between the user's query and the projection/filter are
   * resolved by the renderer.
   */
  function buildQuerySource(
    query: QueryFragment,
    items: QuerySelectItemNode[],
    where: QueryExpressionNode,
  ): QueryFragment {
    const compiled = compiler.compile(instance, parseFragment(query));
    return renderCompiledQuery(
      {
        node: q.uncached.select({ items, from: derivedTable(compiled.node), where }),
        parameters: compiled.parameters,
        interning: compiled.interning,
      },
      dialect,
    );
  }

  /**
   * AND a half-open time-range predicate onto `where` for table `table`, when a
   * `timerange` is given and the table declares a timestamp expression. Tables
   * without a timestamp (or with no timerange) are returned unfiltered — the
   * "where applicable" semantics the caller relies on.
   */
  function appendTimeFilter(
    where: QueryExpressionNode,
    table: string,
    timerange: AbsoluteTimerange | undefined,
  ): QueryExpressionNode {
    const timestamp = view.relations.get(table)?.timestamp;
    if (timerange === undefined || !timestamp) {
      return where;
    }
    const source = QueryNodeBase.parseThrough(timestamp, dialect.context);
    const predicate = windowMacro(source, timerange).lower(dialect.context, q.uncached);
    return q.uncached.binary(where, { and: {} }, predicate);
  }

  /** `SELECT <items> FROM <table> WHERE <where>` over one view table, time-filtered where applicable. */
  function perTableSource(
    items: QuerySelectItemNode[],
    table: string,
    where: QueryExpressionNode,
    timerange: AbsoluteTimerange | undefined,
  ): QueryFragment {
    return renderCompiledQuery(
      compiler.compile(
        instance,
        q.uncached.select({
          items,
          from: tableRelation(q.uncached, table),
          where: appendTimeFilter(where, table, timerange),
        }),
      ),
      dialect,
    );
  }

  /**
   * Reserved hook for restricting which fields substring value-expansion may
   * scan. A Map/derived view scalar (e.g. `K8sPodName` →
   * `ResourceAttributes['k8s.pod.name']`) has no usable index, so a substring
   * lookup over it decompresses and scans the whole Map column — far more
   * expensive than a physical column.
   *
   * For now this is a pass-through: every field is expanded and we accept that
   * cost (bounded by the value timeout and the catalog time window). The earlier
   * structural gate — "a field not bound to a view scalar is a physical column"
   * — was dropped: it is not a trustworthy signal for "cheaply searchable" (a
   * scalar can alias a physical column; a physical column can itself be
   * Map-typed). TODO: reinstate selectively from a schema signal (the field's
   * column dependencies resolved to their `system.columns` types) and/or a
   * per-frame opt-out.
   */
  function searchableFields(
    fields: string[],
    _tables: string[],
    _mode: 'prefix' | 'substring',
  ): string[] {
    return fields;
  }

  /**
   * Restrict a value lookup's table fan-out to the tables that can answer it. A
   * field exists on only some of a combined view's tables — querying the rest
   * fails with an unknown identifier (e.g. `ServiceName` against the
   * `system.parts` table a storage view contributes). Membership comes from
   * {@link tableFieldNames}, so physical columns count, not just view scalars.
   *
   * Known carriers win outright: a table whose schema we could not read is a
   * guess, and `runPerTable` re-throws anything that isn't a missing table, so
   * letting a guess ride along with a carrier lets one bad table discard rows
   * the good one already returned. Unreadable tables are the fallback only when
   * nothing verifiable carries the field at all.
   *
   * Each branch is then collapsed along derivation chains: a derived table's
   * rows are a subset of its parent's, so the shallowest carrier's scan covers
   * every descendant's. Filtering precedes collapsing — an ancestor that does
   * not carry the field is not a stand-in for a descendant that does.
   */
  async function valueLookupTables(
    fields: string[],
    tables: string[],
    signal: AbortSignal,
  ): Promise<string[]> {
    const names = await Promise.all(tables.map((table) => tableFieldNames(table, signal)));
    const carriers = tables.filter((_, index) => {
      const fieldNames = names[index];
      return fieldNames !== undefined && fields.every((field) => fieldNames.has(field));
    });
    if (carriers.length > 0) {
      return collapseToAncestors(view, carriers);
    }
    // Nothing we could read carries the field. A table whose schema is
    // unreadable (absent on this instance, permissions, a failed describe) may
    // still answer, so fall back to those — never alongside a known carrier,
    // whose good rows an unreadable table's unknown identifier would take down
    // with it (`runPerTable` re-throws anything that isn't a missing table).
    return collapseToAncestors(
      view,
      tables.filter((_, index) => names[index] === undefined),
    );
  }

  /**
   * Every name a value lookup against `table` can reference, or `undefined`
   * when the table's columns can't be read.
   *
   * This is exactly `compileTableSchema`'s projection — the table's columns
   * plus its per-row scalars. Aggregate scalars are absent by design: that
   * projection drops them because they cannot share a `SELECT *`, and a value
   * lookup cannot enumerate one either (`WHERE <text of an aggregate> != ''` is
   * an illegal aggregation). Folding the binding's scalars back in would
   * re-admit them and turn a table that simply cannot answer into a failed
   * query — and would mistake a view's rebinding of a name for the physical
   * column of the same name on a sibling table (`Sum` is an aggregate scalar
   * on `metrics_sum`, a physical column on `metrics_histogram`).
   */
  async function tableFieldNames(
    table: string,
    signal: AbortSignal,
  ): Promise<ReadonlySet<string> | undefined> {
    try {
      return await columnNamesFn(table, { signal });
    } catch (error) {
      // `signal.aborted`, not `isAbortError`: `untilAborted` rejects with the
      // raw `signal.reason`, which is a `TimeoutError` for `AbortSignal.timeout`
      // and anything at all for `abort(reason)` — neither is named AbortError,
      // and treating a cancellation as "unreadable" would fan the lookup out
      // over an already-dead signal.
      if (signal.aborted) {
        throw error;
      }
      logger.warn(error as Error, `[autocomplete] Unreadable schema for table "${table}"`);
      return undefined;
    }
  }

  /** `<field>` read as text: every value column reads as text, whatever its type. */
  const asText = (field: string): QueryExpressionNode => lookups.text(q.uncached.ident(field));

  /** `<field as text> != ''`: the rows whose value is worth suggesting. */
  const nonEmpty = (field: string): QueryExpressionNode =>
    q.uncached.binary(asText(field), { not_equal: {} }, EMPTY_STRING);

  /** Whether `field`'s text matches the typed `value`, case-insensitively, by `mode`. */
  const matchNode = (
    field: string,
    value: string,
    mode: 'prefix' | 'substring',
  ): QueryExpressionNode =>
    lookups.matches(asText(field), q.uncached.param('value', value, 'string'), mode);

  /** `<column as text> = <value>` for each {@link MultiValueLookupOptions.equals} entry. */
  const equalsNodes = (equals: MultiValueLookupOptions['equals']): QueryExpressionNode[] =>
    Object.entries(equals ?? {}).map(([column, value], index) =>
      q.uncached.binary(
        asText(column),
        { equal: {} },
        q.uncached.param(`equals_${index}`, value, 'string'),
      ),
    );

  /** Adds a `<column as text> != <value>` condition for each excluded value. */
  const excludesNodes = (excludes: MultiValueLookupOptions['excludes']): QueryExpressionNode[] =>
    Object.entries(excludes ?? {}).flatMap(([column, values], columnIndex) =>
      values.map((value, index) =>
        q.uncached.binary(
          asText(column),
          { not_equal: {} },
          q.uncached.param(`excludes_${columnIndex}_${index}`, value, 'string'),
        ),
      ),
    );

  async function valuesMulti(
    opts: MultiValueLookupOptions,
    tables: string[],
  ): Promise<Record<string, string>[]> {
    const mode = opts.match ?? 'prefix';
    const fields = searchableFields(
      opts.fields.filter((field) => field.trim().length > 0),
      tables,
      mode,
    );
    if (fields.length === 0) {
      return [];
    }
    const carryingTables = opts.query
      ? tables
      : await valueLookupTables(
          [...fields, ...Object.keys(opts.equals ?? {})],
          tables,
          opts.signal,
        );
    if (!opts.query && carryingTables.length === 0) {
      return [];
    }

    const columnNodes = fields.map((field) =>
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(asText(field)),
        q.uncached.unqualifiedIdentifier(field),
      ),
    );

    const nonEmptyFilterNodes = fields.map((field) => nonEmpty(field));

    const value = opts.value?.trim() ?? '';

    // A typed value matches when ANY field matches it (OR across columns), so a
    // search surfaces a tuple if the value the user is after appears in any of
    // its param columns — not only when every column matches. The OR group is
    // AND-ed with the non-empty filters: `(c1 != '' AND …) AND
    // (matches(c1) OR …)`.
    const matchFilterNodes = value ? fields.map((field) => matchNode(field, value, mode)) : [];
    const matchGroup = matchFilterNodes.length > 0 ? [anyOf(matchFilterNodes)] : [];

    const select = columnNodes;
    const where = allOf([
      ...nonEmptyFilterNodes,
      ...equalsNodes(opts.equals),
      ...excludesNodes(opts.excludes),
      ...matchGroup,
    ]);

    let rows: Record<string, string>[];
    if (opts.query) {
      // The query-source path projects from the user's expanded query, whose
      // timestamp column may not survive projection — `timerange` is honored
      // only on the per-table path below (the frame-catalog expansion path).
      rows = await selectDistinct<Record<string, string>>(
        buildQuerySource(opts.query, select, where),
        opts,
      );
    } else {
      const rowGroups = await runPerTable(carryingTables, (t) =>
        selectDistinct<Record<string, string>>(
          perTableSource(select, t, where, opts.timerange),
          opts,
        ),
      );
      rows = rowGroups.flat();
    }

    const seen = new Set<string>();
    const deduped = rows.filter((row) => {
      const key = fields.map((field) => row[field] ?? '').join('\0');
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });

    deduped.sort((a, b) => {
      for (const field of fields) {
        const cmp = (a[field] ?? '').localeCompare(b[field] ?? '');
        if (cmp !== 0) {
          return cmp;
        }
      }
      return 0;
    });

    return deduped.slice(0, opts.limit ?? AUTOCOMPLETE_LIMIT);
  }

  async function valuesSingle(
    opts: ValueLookupOptions & { field: string },
    tables: string[],
  ): Promise<{ value: string }[]> {
    const mode = opts.match ?? 'prefix';
    if (opts.field === '' || searchableFields([opts.field], tables, mode).length === 0) {
      return [];
    }
    const carryingTables = opts.query
      ? tables
      : await valueLookupTables([opts.field], tables, opts.signal);
    if (!opts.query && carryingTables.length === 0) {
      return [];
    }
    const value = opts.value?.trim() ?? '';

    const select = [
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(asText(opts.field)),
        q.uncached.unqualifiedIdentifier('value'),
      ),
    ];
    const whereParts: QueryExpressionNode[] = [nonEmpty(opts.field)];
    if (value) {
      whereParts.push(matchNode(opts.field, value, mode));
    }
    const where = allOf(whereParts);

    let rows: { value: string }[];
    if (opts.query) {
      // See `valuesMulti`: `timerange` applies only on the per-table path.
      rows = await selectDistinct<{ value: string }>(
        buildQuerySource(opts.query, select, where),
        opts,
      );
    } else {
      const rowGroups = await runPerTable(carryingTables, (t) =>
        selectDistinct<{ value: string }>(perTableSource(select, t, where, opts.timerange), opts),
      );
      rows = rowGroups.flat();
    }

    const seen = new Set<string>();
    const deduped = rows.filter((row) => {
      if (seen.has(row.value)) {
        return false;
      }
      seen.add(row.value);
      return true;
    });

    deduped.sort((a, b) => a.value.localeCompare(b.value));
    return deduped.slice(0, AUTOCOMPLETE_LIMIT);
  }

  // One describe per table for this adapter's lifetime — a table's columns are
  // stable for it, yet every keystroke re-asked.
  //
  // Deliberately not `columnNamesFn`, which looks like the same lookup but
  // isn't: that one runs with `allColumns` and refuses to truncate, because it
  // answers "does this table have this field", and it drops the types an
  // editor surfaces. This one must see exactly what the user's own query will,
  // and a partial list is a fine degraded suggestion.
  const describeTable = coalesceByKey((tableName: string) =>
    describeProjection(tableName, describeQueryOptions(new AbortController().signal)),
  );

  const columnsFn: DBViewMetadata['columns'] = async (opts) => {
    const prefix = opts.field?.trim() ?? '';

    let rows: ColumnRow[];

    if (opts.query) {
      const expanded = renderCompiledQuery(
        compiler.compile(instance, parseFragment(opts.query)),
        dialect,
      );
      rows = await engine.query<ColumnRow>(
        lookups.describe(expanded),
        describeQueryOptions(opts.signal),
      );
    } else {
      const mode = opts.mode ?? 'union';
      const requested = opts.tables ?? tableNames;
      // Collapse derivation chains — in opposite directions, because a derived
      // table's columns are a SUPERSET of its parent's (it adds scalars) while
      // its rows are a subset. A union is therefore answered by the deepest
      // alias of each chain, an intersection by the shallowest.
      const tables =
        mode === 'intersection'
          ? collapseToAncestors(view, requested)
          : collapseToDescendants(view, requested);
      if (tables.length === 0) {
        return [];
      }

      const allRows = await runPerTable(tables, (t) => untilAborted(describeTable(t), opts.signal));

      if (mode === 'intersection') {
        // Intersect by case-insensitive name across every table's described
        // columns. The first table's row wins for the surfaced `name` / `type`
        // so the casing the user sees matches the primary table (and we
        // surface SOME type when types differ — a richer per-table type
        // contract isn't part of this layer's job today).
        const lowerNamesPerTable = allRows.map(
          (perTable) => new Set(perTable.map((r) => r.name.toLowerCase())),
        );
        const present = (lower: string) => lowerNamesPerTable.every((set) => set.has(lower));
        const seen = new Set<string>();
        rows = (allRows[0] ?? []).filter((row) => {
          const key = row.name.toLowerCase();
          if (seen.has(key) || !present(key)) {
            return false;
          }
          seen.add(key);
          return true;
        });
      } else {
        // Union: a column is returned if it exists in ANY table. Identifiers
        // are case-sensitive but the catalog surfacing is case-insensitive
        // everywhere else in the completion pipeline — dedup by lowered key so
        // duplicates across tables collapse even when their case disagrees.
        const seen = new Set<string>();
        rows = allRows.flat().filter((row) => {
          const key = row.name.toLowerCase();
          if (seen.has(key)) {
            return false;
          }
          seen.add(key);
          return true;
        });
      }
    }

    const lowerPrefix = prefix.toLowerCase();
    return rows
      .filter((row) => prefix === '' || row.name.toLowerCase().startsWith(lowerPrefix))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, AUTOCOMPLETE_LIMIT)
      .map((row) => ({ name: row.name, type: row.type }));
  };

  const valuesFn = (async (opts) => {
    const tables = opts.tables ?? tableNames;

    if ('fields' in opts) {
      return valuesMulti(opts, tables);
    }

    return valuesSingle(opts, tables);
  }) as DBViewMetadata['values'];

  const tablesFn: DBViewLookups['tables'] = async () => tableNames.map((name) => ({ name }));

  // The driver's structural completion over these lookups; `embedAndComplete`
  // wraps an authored fragment into a statement for it.
  const structural = lookups.completion(engine, {
    columns: columnsFn,
    values: valuesFn,
    tables: tablesFn,
  });

  const metadata: DBViewMetadata = {
    checkSeries: createSeriesChecker(engine, driver, compiler, instance),
    complete: instrumentAutocomplete('complete', (request) =>
      embedAndComplete(structural, request),
    ),
    columns: instrumentAutocomplete('columns', columnsFn),
    columnNames: instrumentAutocomplete('column_names', columnNamesFn),
    check: instrumentAutocomplete('check_table', checkTableFn),
    values: instrumentAutocomplete('values', valuesFn) as DBViewMetadata['values'],
  };
  return metadata;

  /** A user's raw statement as the compiler receives it: parsed at the boundary, its parameters carried along. */
  function parseFragment(query: QueryFragment): QueryNode {
    const fragment = toFragmentObject(query);
    return dialect.parseOrRaw(q.uncached, fragment.sql, fragment.parameters);
  }
}

function allOf(predicates: QueryExpressionNode[]): QueryExpressionNode {
  return predicates.reduce((left, right) => q.uncached.binary(left, { and: {} }, right));
}

function anyOf(predicates: QueryExpressionNode[]): QueryExpressionNode {
  return predicates.reduce((left, right) => q.uncached.binary(left, { or: {} }, right));
}

/** A compiled statement as the relation of a derived table; every compile output is one. */
function derivedTable(input: QueryNode): QueryTableNode {
  const read = NodeRead.of(input);
  if (read.is('select') || read.is('set_operation') || read.is('values')) {
    return read.wrapped();
  }
  if (read.is('syntax') && read.node.body.syntax.position === 'statement') {
    return read.wrapped() as QueryTableNode;
  }
  throw new Error(`A ${read.kind} node is not a statement.`);
}

/**
 * Cap describe / column-lookup queries with a short `partial` timeout so a
 * busy server doesn't stall completion: a suggestion list is a genuinely
 * useful degraded answer. These columns are surfaced for a query the user
 * will run WITHOUT `allColumns`, so the lookup must see exactly what such a
 * query can reference.
 */
function describeQueryOptions(signal: AbortSignal): QueryOptions {
  return {
    kind: 'schema',
    signal,
    timeout: { ms: DESCRIBE_TIMEOUT_MS, onTimeout: 'partial' },
  };
}

/**
 * Options for {@link DBViewMetadata.check} — the exhaustive resolution check,
 * NOT a suggestion list.
 *
 * Rejects on timeout: a partial answer would be a truncated column list
 * indistinguishable from a complete one, and here that reads as "the view
 * resolves" when nothing was checked. The budget is looser than the
 * suggestion path's because this resolves every scalar expression over a
 * possibly very wide table, and a validation run would rather wait than lie.
 * `allColumns` matches the probe's so the two see one table.
 */
function tableCheckOptions(signal: AbortSignal): QueryOptions {
  return {
    kind: 'schema',
    signal,
    timeout: { ms: TABLE_CHECK_TIMEOUT_MS, onTimeout: 'reject' },
    allColumns: true,
  };
}

/**
 * Settle with `promise`, or reject as soon as `signal` aborts — without
 * cancelling `promise` itself. Lets a shared, cached lookup outlive any one
 * caller giving up on it.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
