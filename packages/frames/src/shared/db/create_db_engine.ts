import { SpanKind, type Attributes, type Span } from '@opentelemetry/api';
import type { DBWork } from '@noemata/std/db_work.ts';
import { DB_QUERY_KIND_RESULT_REUSE } from '@noemata/std/db_work.ts';
import { abortError } from '@noemata/std/abort.ts';
import { parseDBProxyTiming } from '@noemata/std/db_proxy_timing.ts';
import { stringify } from '@noemata/std/stringify.ts';
import type { QueryFragment, RenderedFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  withActiveSpan,
  measureQueryWork,
  formatStatement,
  formatParameters,
  captureStatement,
  extractDbOperation,
  dbClientMetrics,
  dbClientMetricAttributes,
  errorTypeOf,
  recordDBServerSummary,
  METER_SCOPE_DB,
} from '@noemata/telemetry';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_DB_NAMESPACE,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_RESPONSE_RETURNED_ROWS,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_CACHE_EVICTION_REASON,
  ATTR_NOEMATA_DB_EXECUTED_SQL,
  ATTR_NOEMATA_DB_FORMAT,
  ATTR_NOEMATA_DB_EXTERNAL_TABLES,
  ATTR_NOEMATA_DB_PARAMETERS,
  ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT,
  ATTR_NOEMATA_DB_PROXY_UPSTREAM,
  ATTR_NOEMATA_DB_QUERY_ID,
  ATTR_NOEMATA_DB_REQUEST_BYTES,
  ATTR_NOEMATA_DB_RESOURCES,
  ATTR_NOEMATA_DB_RESPONSE_BYTES,
  isExecutedDBCacheState,
  workAttributes,
  type DBCacheState,
} from '@noemata/telemetry/semconv';
import { Table } from '@noemata/table/table.ts';
import type { ParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { InstalledResourcesNode } from './resources/installed_resources_node.ts';
import { resourceTableSource } from './resources/resource_table_source.ts';
import { compiledPlan } from './compiled_plan.ts';
import { PlanDemandReporter } from './plan_demand_reporter.ts';
import { PreparedStatement } from './prepared_statement.ts';
import { createViewMetadata } from './create_view_metadata.ts';
import type { DBViewMetadata } from './db_view_metadata.ts';
import { executeInMemoryOnly, executePlan } from './execute_plan.ts';
import { ExecutionRegions } from './execution_regions.ts';
import { CallingThreadInMemoryEngine, type InMemoryRuntime } from './in_memory_engine.ts';
import { createInlineExecutor } from './in_memory_executor.ts';
import { ViewCompiler } from './view_compiler.ts';
import { createTableColumnProbe } from './table_column_probe.ts';
import type { DBDriver } from './db_driver.ts';
import type { DBResources } from './resources/db_resources.ts';
import type { OwnedDBEngine } from './db_engine.ts';
import { QueryCache, type QueryCacheOptions } from './query_cache.ts';
import { RevisionTableCache } from './revision_table_cache.ts';
import type { QueryOptions } from './query_options.ts';

/** How long discovered resources holding a rollup that is not ready are answered before they are read again. */
const UNREADY_ROLLUP_MAX_AGE_MS = 30_000;

/** Initial delay before retrying a failed table-resource lookup; doubles after each consecutive failure. */
const FAILED_DISCOVERY_RETRY_MS = 5_000;

/** The longest wait between two discoveries of a table whose lookups keep failing. */
const FAILED_DISCOVERY_MAX_RETRY_MS = 300_000;

/**
 * Creates a query engine over a database driver. Without `inMemory` the
 * engine plans and runs its in-memory work on the calling thread, with an
 * engine that it creates and that the disposal of the result disposes.
 * `now` supplies the engine clock in epoch milliseconds for route choices
 * and plan demand records. Defaults to `Date.now`.
 */
export function createDBEngine(
  driver: DBDriver,
  options: {
    logger: Logger;
    cache?: QueryCacheOptions;
    inMemory?: InMemoryRuntime;
    now?: () => number;
  },
): OwnedDBEngine {
  const { logger } = options;
  const now = options.now ?? Date.now;
  const { runtime: inMemory, owned } = inMemoryRuntime(driver, options.inMemory);
  const statements = { engine: inMemory.engine, regions: new ExecutionRegions() };
  const cacheAttributes = { [ATTR_DB_SYSTEM_NAME]: driver.dialect };
  const queryCache = new QueryCache({
    ...options.cache,
    sizeOf: resultBytes,
    observer: {
      retained(bytes) {
        dbClientMetrics.cacheEntries.add(1, cacheAttributes);
        dbClientMetrics.cacheBytes.add(bytes, cacheAttributes);
      },
      dropped(bytes, reason) {
        dbClientMetrics.cacheEntries.add(-1, cacheAttributes);
        dbClientMetrics.cacheBytes.add(-bytes, cacheAttributes);
        dbClientMetrics.cacheEvictions.add(1, {
          ...cacheAttributes,
          [ATTR_NOEMATA_DB_CACHE_EVICTION_REASON]: reason,
        });
      },
      refused() {
        dbClientMetrics.cacheEvictions.add(1, {
          ...cacheAttributes,
          [ATTR_NOEMATA_DB_CACHE_EVICTION_REASON]: 'oversized',
        });
      },
    },
  });

  // What is known about each physical table, by name; a table missing here
  // compiles as if no index or rollup covered it. Read once per table per
  // deployment revision and shared by every view bound on it. Each read
  // constructs a node per table, which the views bound after it bind. A failed
  // lookup is logged, and the table compiles as unknown until a background
  // retry succeeds. Retrying before a bind would delay later frames' first
  // render by the lookup timeout. Failing the query would make a database
  // restart fail frames and workflows.
  const known = new RevisionTableCache<InstalledResourcesNode>({
    read: async (tables) =>
      (await driver.resources.discover(tables, query)).map((resources) =>
        resources === undefined ? undefined : new InstalledResourcesNode(resources),
      ),
    onError: (tables, error) =>
      logger.warn(
        error as Error,
        `[scan] Unreadable catalog metadata for ${tables.map((table) => `"${table}"`).join(', ')}`,
      ),
    // A rollup that is not ready yet becomes ready without a new revision.
    maxAgeMs: ({ body: resources }) =>
      resources.rollups.some((rollup) => !rollup.ready) ? UNREADY_ROLLUP_MAX_AGE_MS : null,
    retryAfterMs: (failures) =>
      Math.min(FAILED_DISCOVERY_RETRY_MS * 2 ** (failures - 1), FAILED_DISCOVERY_MAX_RETRY_MS),
    now: () => Date.now(),
  });

  /**
   * The latest discovery of a physical table. A compile reads it for each
   * table it reads, so a rediscovery reaches only the compiles that read a
   * rediscovered table.
   */
  const discovered: DBResources = (table) => known.get(table);

  // One per engine: a physical table's columns are the same answer for every
  // view bound on the connection, so the probe is paid once and shared.
  const tableColumns = createTableColumnProbe(driver, query);

  function query(
    input: QueryFragment | RenderedFragment,
    queryOptions: QueryOptions,
  ): Promise<any> {
    const isArrow = queryOptions.format === 'arrow';
    const format = isArrow ? 'arrow' : 'json';
    // The tables to upload, if any. Their bytes are serialized inside the
    // driver's send, so a cache hit never pays for them.
    const data =
      isArrow && queryOptions.data !== undefined && queryOptions.data.size > 0
        ? queryOptions.data
        : undefined;

    const frag = toFragmentObject(input);
    const operation = extractDbOperation(frag.sql);
    const statement = formatStatement(frag.sql, frag.parameters);
    // The cache keys on the statement, not on this: a caller declaring a
    // different kind joins the flight already underway rather than scheduling
    // one of its own, which is what sharing means.
    const work: DBWork = { kind: queryOptions.kind };

    const startedAt = performance.now();
    let cache: DBCacheState = 'bypass';
    let errorType: string | undefined;
    // Set by the driver's send; counted in the `finally`, once the cache
    // outcome the labels carry is known.
    let requestBytes: number | undefined;
    let responseBytes: number | undefined;
    // Read at record time: the cache outcome, the error, and the ambient
    // component are only known once the statement has run.
    const metricAttributes = (): Attributes =>
      dbClientMetricAttributes({ system: driver.dialect, operation, work, cache, errorType });

    return withActiveSpan(
      operation ?? `${driver.dialect}.query`,
      {
        scope: METER_SCOPE_DB,
        kind: SpanKind.CLIENT,
        attributes: {
          [ATTR_DB_SYSTEM_NAME]: driver.dialect,
          [ATTR_NOEMATA_DB_FORMAT]: format,
          ...workAttributes(work),
          ...(operation ? { [ATTR_DB_OPERATION_NAME]: operation } : {}),
          ...(statement ? { [ATTR_DB_QUERY_TEXT]: statement } : {}),
          ...(data ? { [ATTR_NOEMATA_DB_EXTERNAL_TABLES]: data.size } : {}),
          ...(driver.namespace ? { [ATTR_DB_NAMESPACE]: driver.namespace } : {}),
          ...(queryOptions.resources !== undefined && {
            [ATTR_NOEMATA_DB_RESOURCES]: queryOptions.resources,
          }),
        },
      },
      async (span) => {
        try {
          // What runs, and — captured with its values substituted in — the
          // statement that stands on its own. `db.query.text` keeps the
          // parameterized form as the statement's stable fingerprint.
          const bound = measureQueryWork('bind_request', () => driver.bind(input));
          const { executable } = bound;
          const executedSql =
            statement === undefined ? undefined : captureStatement(bound.readable, executable.sql);
          if (executedSql !== undefined) {
            span.setAttribute(ATTR_NOEMATA_DB_EXECUTED_SQL, executedSql);
          }
          // Stamped here rather than on the result: a query is most worth
          // reconstituting when it FAILED, and that path never reaches the
          // result stamping below.
          const capturedParameters = formatParameters(frag.parameters);
          if (capturedParameters !== undefined) {
            span.setAttribute(ATTR_NOEMATA_DB_PARAMETERS, capturedParameters);
          }
          const { settings } = driver.resolveQueryOptions(queryOptions);
          // The uploaded tables are part of the statement's identity, so they
          // join the key by `Table.id`, which needs no pass over their bytes.
          // Sorted, so the key depends on which table is bound under which
          // name and not on the map's insertion order.
          const uploaded =
            data === undefined
              ? ''
              : [...data]
                  .map(([name, table]) => `${name}=${table.id}`)
                  .sort()
                  .join(',');
          const key = `${stringify({ sql: executable.sql, parameters: keyedValue(executable.parameters), settings, format })}\u0000${uploaded}`;
          // The cache owns cancellation: its signal drops only when the last
          // caller sharing the statement leaves, so one caller's abort can't
          // cancel a call others are still waiting on.
          const result = await queryCache.getOrFetch<unknown>(
            key,
            queryOptions.signal,
            (signal): Promise<unknown> => {
              const send = {
                work,
                signal,
                settings,
                data,
                text: frag.sql,
                onBytes: (bytes: number) => {
                  responseBytes = bytes;
                  span.setAttribute(ATTR_NOEMATA_DB_RESPONSE_BYTES, bytes);
                },
                onRequestBytes: (bytes: number) => {
                  requestBytes = bytes;
                  span.setAttribute(ATTR_NOEMATA_DB_REQUEST_BYTES, bytes);
                },
              };
              return isArrow
                ? driver.send(executable, { ...send, format: 'arrow' })
                : driver.send(executable, { ...send, format: 'json' });
            },
            {
              onOutcome: (state) => {
                cache = state;
              },
              // A recorded evaluation (workflow, action) must observe the
              // database at evaluation time; in-flight sharing is unaffected.
              replay: DB_QUERY_KIND_RESULT_REUSE[work.kind] === 'replay',
            },
          );

          span.setAttribute(ATTR_NOEMATA_DB_CACHE, cache);
          const rows = resultRowCount(result);
          if (rows !== undefined) {
            span.setAttribute(ATTR_DB_RESPONSE_RETURNED_ROWS, rows);
            dbClientMetrics.responseRows.record(rows, metricAttributes());
          }
          stampResultTelemetry(
            driver,
            span,
            result,
            isExecutedDBCacheState(cache),
            metricAttributes(),
          );
          return result;
        } catch (error) {
          // A caller-signalled abort (a superseded query, a client
          // disconnect) is cancellation, not failure. Normalize it to a
          // recognizable `AbortError` so the span ends cancelled (not
          // ERROR, no exception log) and the duration/count metrics record
          // no `error.type`. A driver rejects an aborted request with
          // whatever its client throws, so the signal is the authoritative
          // discriminator.
          if (queryOptions.signal.aborted) {
            throw abortError();
          }
          errorType = errorTypeOf(error);
          throw error;
        } finally {
          const attributes = metricAttributes();
          dbClientMetrics.operationDuration.record(
            (performance.now() - startedAt) / 1000,
            attributes,
          );
          dbClientMetrics.operationCount.add(1, attributes);
          if (requestBytes !== undefined) {
            dbClientMetrics.requestBytes.add(requestBytes, attributes);
          }
          if (responseBytes !== undefined) {
            dbClientMetrics.responseBytes.add(responseBytes, attributes);
          }
        }
      },
    );
  }

  /** Returns the physical table read by each table binding in `view`. */
  function physicalTables(view: ParameterizedViewNode): string[] {
    return [...view.relations.values()].map((binding) => {
      const source = resourceTableSource(binding);
      return 'refused' in source ? binding.table : source.table;
    });
  }

  const compiler = new ViewCompiler(driver, discovered, { now });
  const demand = new PlanDemandReporter(now, driver.queryDialect);

  const createMetadata = (instance: ViewInstanceNode): DBViewMetadata =>
    createViewMetadata({ engine, driver, compiler, instance, logger, tableColumns });

  const engine: OwnedDBEngine = {
    dialect: driver.dialect,
    queryDialect: driver.queryDialect,
    resolveQueryOptions: (options) => driver.resolveQueryOptions(options),
    measurementSettings: driver.measurementSettings,
    render(node, renderOptions) {
      return driver.render(node, renderOptions);
    },
    query,
    discover: async (instance) => {
      await known.prepare(physicalTables(instance.parameterized));
      return instance;
    },
    compiler,
    compileStatement: (instance, statement, context, compileOptions) =>
      compiler.compileStatement(instance, statement, context, compileOptions),
    setRevision(revision) {
      known.setRevision(revision);
    },
    viewDialect: driver.viewDialect,
    plan: (compiled, target) =>
      measureQueryWork('plan', () => {
        const plan = compiledPlan(driver, compiled, { regions: statements.regions, target });
        demand.planned(plan, compiled.resources);
        compiled.resources.release();
        return plan;
      }),
    planDemandTime: () => demand.time(),
    prepare: (compiled, reads, instance, own) =>
      measureQueryWork('plan', () => {
        const prepared = PreparedStatement.prepare(
          { driver, compiler, regions: statements.regions },
          compiled,
          reads,
          instance,
          own,
        );
        demand.prepared(prepared, compiled.resources);
        compiled.resources.release();
        return prepared;
      }),
    execute: (plan, executeOptions = {}) =>
      executePlan(engine, driver, plan, executeOptions, statements),
    executeInMemory: (plan, tables, executeOptions) =>
      executeInMemoryOnly(engine, plan, tables, executeOptions, inMemory.executor),
    metadata: (instance) => compiler.metadata(instance, createMetadata),
    [Symbol.dispose]: () => {
      demand[Symbol.dispose]();
      statements.regions[Symbol.dispose]();
      owned?.[Symbol.dispose]();
    },
  };
  return engine;
}

/**
 * Where a DB engine of `driver` runs its in-memory work: `provided`, or a
 * runtime on the calling thread whose engine the DB engine owns and disposes
 * (`owned`). The owner of a provided runtime ends it.
 */
function inMemoryRuntime(
  driver: Pick<DBDriver, 'dialect' | 'queryDialect'>,
  provided: InMemoryRuntime | undefined,
): { runtime: InMemoryRuntime; owned: Disposable | null } {
  if (provided !== undefined) {
    return { runtime: provided, owned: null };
  }
  const engine = new CallingThreadInMemoryEngine({
    dialect: driver.queryDialect.inMemoryStatements.dialect,
    rules: { [driver.dialect]: driver.queryDialect.inMemoryTypeRules },
  });
  return { runtime: { executor: createInlineExecutor(), engine }, owned: engine };
}

/**
 * Lift the server-reported query id and scan/result summary off the result
 * table's transport provenance onto the active span and the per-component
 * counters. The driver stamps that provenance on {@link Table.source} for a
 * remote result; the in-memory path has no transport, so nothing is stamped
 * there.
 *
 * A cache-served read replays the originating execution's table, transport
 * headers and all, so `executed` gates the summary and the proxy's own timing —
 * both belong to the one span that ran the query. The query id is identity, not
 * cost, so it stays: it names which execution served this read. A statement
 * this span dispatched itself already carries the same id, stamped by
 * `dbStatementTags` before it was sent; this covers the reads served without a
 * dispatch.
 */
function stampResultTelemetry(
  driver: DBDriver,
  span: Span,
  result: unknown,
  executed: boolean,
  attributes: Attributes,
): void {
  const source = result instanceof Table ? result.source : undefined;
  const transport = source && 'database' in source ? source.database.transport : undefined;
  if (!transport) {
    return;
  }
  if (transport.queryId) {
    span.setAttribute(ATTR_NOEMATA_DB_QUERY_ID, transport.queryId);
  }
  if (!executed) {
    return;
  }
  recordDBServerSummary(span, driver.resultSummary(transport), attributes);
  // The driver does not parse this: the proxy hop is Noemata's own, and reports
  // what it spent in the same response that carries the database's summary.
  const proxyTiming = parseDBProxyTiming(transport.responseHeaders);
  if (proxyTiming) {
    span.setAttribute(ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT, proxyTiming.queueS);
    span.setAttribute(ATTR_NOEMATA_DB_PROXY_UPSTREAM, proxyTiming.upstreamS);
  }
}

/** Number of initial rows used to estimate a JSON result's size. */
const JSON_SIZE_SAMPLE_ROWS = 16;

/**
 * Estimates a query result's size for the cache budget. A {@link Table} uses
 * its Arrow IPC payload. A JSON result uses the serialized size of its first
 * rows, scaled to the full row count.
 */
function resultBytes(result: unknown): number {
  if (result instanceof Table) {
    return result.encodedArrow()?.byteLength ?? 0;
  }
  if (Array.isArray(result) && result.length > 0) {
    const sample = result.slice(0, JSON_SIZE_SAMPLE_ROWS);
    const serialized = JSON.stringify(sample, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    return (serialized.length / sample.length) * result.length;
  }
  return 0;
}

/** Best-effort row count from a JSON (array) or Arrow ({@link Table}) result. */
function resultRowCount(result: unknown): number | undefined {
  if (Array.isArray(result)) {
    return result.length;
  }
  if (typeof result === 'object' && result !== null && 'numRows' in result) {
    const value = (result as { numRows: unknown }).numRows;
    return typeof value === 'number' ? value : undefined;
  }
  return undefined;
}

/**
 * Returns a JSON-safe query-cache key value that distinguishes `-0`,
 * infinities, and NaN. Maps are keyed by their entries, including when nested
 * in arrays, Maps, or plain objects.
 */
function keyedValue(value: unknown): unknown {
  if (typeof value === 'number') {
    return Object.is(value, -0) || !Number.isFinite(value)
      ? { [NUMBER_KEY]: Object.is(value, -0) ? '-0' : String(value) }
      : value;
  }
  if (value instanceof Map) {
    // JSON serializes a Map as `{}`, so encode its entries in iteration order.
    return { [MAP_KEY]: [...value].map(([key, entry]) => [keyedValue(key), keyedValue(entry)]) };
  }
  if (Array.isArray(value)) {
    const keyed = value.map(keyedValue);
    return keyed.some((element, index) => element !== value[index]) ? keyed : value;
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    let keyed: Record<string, unknown> | undefined;
    for (const [name, field] of Object.entries(value)) {
      const converted = keyedValue(field);
      if (converted !== field) {
        (keyed ??= { ...value })[name] = converted;
      }
    }
    return keyed ?? value;
  }
  return value;
}

/** The property name used to encode Map entries in {@link keyedValue}. */
const MAP_KEY = '\u0000map';

/** The key of a keyed number that JSON does not write (see {@link keyedValue}). */
const NUMBER_KEY = '\u0000number';
