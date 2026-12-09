import type { Table } from '@noemata/table/table.ts';

/**
 * Provenance for a {@link Table}: a recursive tree describing how this
 * value was produced, so a consumer can inspect the query chain and the
 * responses behind the data.
 *
 * Two node kinds (external variant):
 * - {@link DatabaseSource} — a leaf produced by evaluating a query
 *   (remote SQL, or the in-memory SQL fast path). Carries the query,
 *   transport headers, and the provenance of the tables it ran against.
 * - {@link MemorySource} — a node produced by combining other tables
 *   in memory ({@link Table.joinLeft} / {@link Table.cross}). Branches
 *   the tree across the contributing sources.
 *
 * Single-input transforms (filter, select, derive, rollup, unnest, …)
 * carry the source forward unchanged — they add no node, since an
 * unlabelled single-child wrapper would carry no information beyond its
 * child. So a derived table still reports the query its data came from.
 */
export type TableSource = DatabaseSource | MemorySource;

/** A table produced by evaluating a query. */
export interface DatabaseSource {
  database: {
    query?: QueryProvenance;
    transport?: TransportProvenance;
    /**
     * The tables the query ran against — in-memory / external tables —
     * keyed by SQL name, each mapped to its own provenance. Inputs with
     * no provenance of their own (e.g. a literal `fromArrays` table) are
     * omitted, so this holds only tables there is something to inspect.
     */
    inputs?: ReadonlyMap<string, TableSource>;
  };
}

/** A table produced by an in-memory combine of other tables. */
export interface MemorySource {
  memory: {
    sources: readonly TableSource[];
  };
}

/** The SQL behind a table: what was requested vs what executed. */
interface QueryProvenance {
  /** User-authored / requested SQL, before identifier & parameter binding. */
  text?: string;
  /** SQL actually dispatched to the database. */
  executed: string;
  /** Residual bound parameters dispatched with {@link executed}. */
  parameters?: Readonly<Record<string, unknown>>;
}

/** A set of HTTP headers; multi-value headers keep their array form. */
export type HeaderRecord = Readonly<Record<string, string | string[]>>;

/**
 * Transport-level metadata for a database-backed table.
 *
 * **These describe one execution, and the table carrying them may be shared.**
 * The query cache hands the same `Table` to every read of an identical query,
 * so a consumer that turns `responseHeaders` into a cost figure must first
 * establish that its read is the one that ran the query (`noemata.db.cache`
 * is `miss` or `bypass`) — otherwise it counts that execution once per reader.
 */
export interface TransportProvenance {
  /** Headers sent with the request (e.g. injected `traceparent`). */
  requestHeaders?: HeaderRecord;
  /** Headers returned by the server (e.g. `X-ClickHouse-Summary`). */
  responseHeaders?: HeaderRecord;
  /** Server-assigned query id, when reported. */
  queryId?: string;
}

/**
 * Build a {@link DatabaseSource}, dropping empty optional fields so the
 * provenance object stays free of noise (`parameters: undefined`, an
 * empty `transport`, etc.).
 */
export function databaseSource(params: {
  text?: string;
  executed: string;
  parameters?: Record<string, unknown>;
  transport?: TransportProvenance;
  inputs?: ReadonlyMap<string, TableSource>;
}): DatabaseSource {
  const { text, executed, parameters, transport, inputs } = params;
  const hasParams = parameters !== undefined && Object.keys(parameters).length > 0;
  return {
    database: {
      query: {
        ...(text !== undefined ? { text } : {}),
        executed,
        ...(hasParams ? { parameters } : {}),
      },
      ...(transport ? { transport } : {}),
      ...(inputs ? { inputs } : {}),
    },
  };
}

/**
 * Build a {@link MemorySource} node from the sources of combined input
 * tables (e.g. a join's two sides). Sourceless inputs are dropped;
 * returns `undefined` when no input has provenance, so a combine of
 * literal tables carries none.
 */
export function memorySource(
  sources: readonly (TableSource | undefined)[],
): MemorySource | undefined {
  const defined = sources.filter((s): s is TableSource => s !== undefined);
  return defined.length > 0 ? { memory: { sources: defined } } : undefined;
}

/**
 * Collect the provenance of a query's input tables, keyed by SQL name.
 * Tables with no source of their own are omitted; returns `undefined`
 * when none qualify, so callers can spread it without an empty map.
 */
export function collectInputSources(
  data: ReadonlyMap<string, Table> | undefined,
): ReadonlyMap<string, TableSource> | undefined {
  if (!data || data.size === 0) {
    return undefined;
  }
  const inputs = new Map<string, TableSource>();
  for (const [name, table] of data) {
    if (table.source) {
      inputs.set(name, table.source);
    }
  }
  return inputs.size > 0 ? inputs : undefined;
}
