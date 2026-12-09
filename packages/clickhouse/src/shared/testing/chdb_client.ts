import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { Readable } from 'node:stream';
import type {
  ClickHouseSettings,
  CommandParams,
  CommandResult,
  DataFormat,
  ExecParams,
  ExecResult,
  InsertParams,
  InsertResult,
  PingResult,
  QueryParams,
} from '@clickhouse/client';
import { parseError } from '@clickhouse/client';
import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';
import { checkAborted, toSignal } from './chdb_abort.ts';
import type { ChDBSessionHandle } from './chdb_session_registry.ts';
import { buildParamSetPrefix } from './format_chdb_param.ts';
import { runChDBArrowQuery } from './run_chdb_arrow_query.ts';

/**
 * `BaseResultSet`-shaped object returned from {@link createChDBClient}'s
 * `query` method. Only the methods used by Noemata code are populated;
 * the rest throw, mirroring how the real client handles a misused format.
 */
function createResultSet(
  text: string,
  queryId: string,
): {
  text(): Promise<string>;
  json<T>(): Promise<T>;
  stream(): never;
  close(): void;
  query_id: string;
  response_headers: Record<string, string>;
} {
  return {
    text: async () => text,
    json: async <T>() => parseJSONEachRow(text) as T,
    stream: () => {
      throw new Error('chDB shim: stream() is not supported on json query results');
    },
    close: () => {},
    query_id: queryId,
    response_headers: {},
  };
}

function parseJSONEachRow(text: string): unknown[] {
  if (!text) {
    return [];
  }
  const lines = text.split('\n');
  const rows: unknown[] = [];
  for (const line of lines) {
    if (line.length === 0) {
      continue;
    }
    rows.push(JSON.parse(line));
  }
  return rows;
}

function runChDB(handle: ChDBSessionHandle, sql: string, format?: string): string {
  try {
    return format === undefined ? handle.session.query(sql) : handle.session.query(sql, format);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw parseError(message);
  }
}

/**
 * Build an `INSERT INTO <table> [(<cols>)] FORMAT JSONEachRow\n<json>\n...`
 * statement from an array of row objects.
 */
function buildJSONEachRowInsert(
  table: string,
  values: readonly unknown[],
  columns?: readonly string[] | { except: readonly string[] },
): string {
  const colsClause = (() => {
    if (!columns) return '';
    if (Array.isArray(columns)) {
      return ` (${columns.map((c) => `\`${c}\``).join(', ')})`;
    }
    if (typeof columns === 'object' && 'except' in columns) {
      const list = (columns as { except: readonly string[] }).except
        .map((c) => `\`${c}\``)
        .join(', ');
      return ` (* EXCEPT (${list}))`;
    }
    return '';
  })();
  const payload = values.map((v) => JSON.stringify(v)).join('\n');
  return `INSERT INTO ${table}${colsClause} FORMAT JSONEachRow\n${payload}`;
}

/**
 * The value-less exec path only supports queries ending in `FORMAT
 * ArrowStream` (as `executeArrowQuery` emits). Assert that and return the
 * query unchanged; the ArrowStream bytes come back in memory via
 * `queryAsync(...).bytes()`.
 */
function assertArrowExecQuery(query: string): string {
  if (!/\bFORMAT\s+ArrowStream\b/i.test(query)) {
    throw new Error(
      `chDB shim: exec() only supports queries ending in FORMAT ArrowStream — got: ${query.slice(0, 200)}`,
    );
  }
  return query;
}

const INSERT_WITH_FORMAT = /^INSERT\s+INTO\s+(?<table>.+?)\s+FORMAT\s+(?<format>\w+)$/is;

/**
 * `@clickhouse/client` declares `ExecParamsWithValues` but does
 * not re-export it from its index, so mirror the shape here. `values` is
 * the pre-encoded request body the real client POSTs verbatim.
 */
type ExecParamsWithValues = ExecParams & { values: unknown };

/**
 * Render `clickhouse_settings` into a SQL `SETTINGS` clause. The real
 * client passes them as URL search params, but chDB's Node binding takes
 * a SQL string and nothing else. Rendering whatever the caller passed —
 * rather than hardcoding the settings the OTel sink happens to need —
 * keeps the shim from silently diverging from the server.
 */
export function renderSettingsClause(settings: ClickHouseSettings | undefined): string {
  const entries = Object.entries(settings ?? {}).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return '';
  }
  const rendered = entries.map(([key, value]) => {
    if (typeof value === 'number') {
      return `${key} = ${value}`;
    }
    if (typeof value === 'boolean') {
      return `${key} = ${value ? 1 : 0}`;
    }
    if (typeof value === 'string') {
      return `${key} = '${escapeSingleQuote(value)}'`;
    }
    throw new Error(`chDB shim: unsupported setting value for '${key}': ${typeof value}`);
  });
  return ` SETTINGS ${rendered.join(', ')}`;
}

/**
 * `exec({ query, values })` is how `@clickhouse/client` sends a
 * pre-encoded body under a custom FORMAT clause — the path the OTel sink
 * uses for RowBinary, since the client refuses to serialize that format
 * itself. chDB accepts SQL strings only, so spill the body to a
 * session-scoped tmp file and read it back through the `file()` table
 * function; `RowBinaryWithNamesAndTypes` is self-describing, so no
 * structure argument is needed.
 */
async function execInsertWithValues(
  handle: ChDBSessionHandle,
  params: ExecParamsWithValues,
): Promise<void> {
  const groups = INSERT_WITH_FORMAT.exec(params.query.trim())?.groups;
  if (groups === undefined) {
    throw new Error(
      `chDB shim: exec() with values only supports 'INSERT INTO <table> FORMAT <format>' — got: ${params.query.slice(0, 200)}`,
    );
  }
  const { table, format } = groups;
  if (format !== 'RowBinaryWithNamesAndTypes') {
    throw new Error(`chDB shim: exec() insert format '${format}' is not supported`);
  }
  const bytes = await collectBytes(params.values);
  const filePath = joinPath(handle.tmpDir, `ins_${randomUUID()}.bin`);
  writeFileSync(filePath, bytes);
  try {
    const sql =
      `${buildParamSetPrefix(params.query_params)}` +
      `INSERT INTO ${table} ` +
      `SELECT * FROM file('${escapeSingleQuote(filePath)}', '${format}')` +
      renderSettingsClause(params.clickhouse_settings);
    runChDB(handle, sql);
  } finally {
    try {
      unlinkSync(filePath);
    } catch {
      /* best-effort */
    }
  }
}

/**
 * Drain a `Readable | Buffer | Uint8Array` into a single Buffer. The
 * exec-insert path needs the full bytes on disk before chDB can read them.
 */
async function collectBytes(values: unknown): Promise<Buffer> {
  if (values instanceof Uint8Array) {
    return Buffer.from(values);
  }
  if (values instanceof Readable) {
    const chunks: Buffer[] = [];
    for await (const chunk of values) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new Error(
    `chDB shim: RowBinary insert values must be a Readable stream, Buffer, or Uint8Array — got ${typeof values}`,
  );
}

function escapeSingleQuote(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * Create a {@link ClickHouseClientLike} backed by a chDB session.
 *
 * The session is owned by the caller (typically the registry in
 * `chdb_session_registry.ts`); calling `close()` on the returned client
 * releases its reference, but the underlying session is cleaned up by
 * the registry when its refcount reaches zero.
 *
 * The shim implements only what Noemata tests exercise:
 * - `query` / `command` / `insert`: JSONEachRow read & write paths
 * - `exec` without `values`: ArrowStream-only, returned in memory via
 *   `queryAsync(...).bytes()`
 * - `exec` with `values`: `INSERT INTO <table> FORMAT
 *   RowBinaryWithNamesAndTypes`, spilled to a tmp file and read via
 *   `file()` — the OTel sink's write path
 * - `ping`: always returns `{ success: true }` since the session is
 *   in-process
 * - `close`: releases the session-registry reference
 *
 * Format support outside JSONEachRow / ArrowStream / RowBinary throws.
 */
export function createChDBClient(
  handle: ChDBSessionHandle,
  options: { database: string | null } = { database: null },
): ClickHouseClientLike {
  let closed = false;
  // A client bound to a database runs each statement in it and switches the
  // shared session back afterwards, as a server connection's `database` does.
  const { database } = options;
  const restore =
    database === null ? null : runChDB(handle, 'SELECT currentDatabase()', 'TSVRaw').trim();
  const run = (sql: string, format?: string): string =>
    database === null
      ? runChDB(handle, sql, format)
      : runChDB(handle, `USE ${database};\n${sql};\nUSE ${restore}`, format);

  function ensureOpen(): void {
    if (closed) {
      throw new Error('chDB client is closed');
    }
  }

  const client = {
    async query<Format extends DataFormat = 'JSON'>(
      params: QueryParams & { format?: Format },
    ): Promise<ReturnType<typeof createResultSet>> {
      ensureOpen();
      // chDB's native `query()` is synchronous — without yielding to the
      // microtask queue, a caller that aborts the signal in the same tick
      // (`const p = client.query(...); controller.abort();`) would race and
      // lose. Yielding lets the abort settle before we honor it.
      await Promise.resolve();
      const signal = toSignal(params.abort_signal);
      checkAborted(signal);
      const format = (params.format ?? 'JSON') as string;
      if (format !== 'JSONEachRow' && format !== 'JSON') {
        throw new Error(`chDB shim: unsupported query format '${format}'`);
      }
      const queryId = params.query_id ?? randomUUID();
      // The read path takes settings too — a probe that asks for MATERIALIZED
      // columns, a lookup that caps `max_execution_time`. Dropping them here
      // would leave every such contract untested and quietly passing.
      const sql =
        `${buildParamSetPrefix(params.query_params)}${params.query}` +
        renderSettingsClause(params.clickhouse_settings);
      const out = run(sql, 'JSONEachRow');
      checkAborted(signal);
      return createResultSet(out, queryId);
    },

    async command(params: CommandParams): Promise<CommandResult> {
      ensureOpen();
      await Promise.resolve();
      checkAborted(toSignal(params.abort_signal));
      const queryId = params.query_id ?? randomUUID();
      const sql = `${buildParamSetPrefix(params.query_params)}${params.query}`;
      run(sql);
      return {
        query_id: queryId,
        summary: undefined,
        response_headers: {},
        http_status: 200,
      } as unknown as CommandResult;
    },

    async insert<T>(params: InsertParams<unknown, T>): Promise<InsertResult> {
      ensureOpen();
      await Promise.resolve();
      checkAborted(toSignal(params.abort_signal));
      const queryId = params.query_id ?? randomUUID();
      const format = params.format ?? 'JSONEachRow';

      const values = params.values as readonly T[];
      if (!Array.isArray(values)) {
        throw new Error('chDB shim: insert() only accepts an array of rows');
      }
      if (values.length === 0) {
        return {
          executed: false,
          query_id: '',
          summary: undefined,
          response_headers: {},
          http_status: 200,
        } as unknown as InsertResult;
      }
      if (format !== 'JSONEachRow') {
        throw new Error(`chDB shim: insert format '${format}' is not supported`);
      }
      const sql = `${buildParamSetPrefix(params.query_params)}${buildJSONEachRowInsert(
        params.table,
        values,
        params.columns,
      )}`;
      run(sql);
      return {
        executed: true,
        query_id: queryId,
        summary: undefined,
        response_headers: {},
        http_status: 200,
      } as unknown as InsertResult;
    },

    async exec(params: ExecParams | ExecParamsWithValues): Promise<ExecResult<unknown>> {
      ensureOpen();
      await Promise.resolve();
      const signal = toSignal(params.abort_signal);
      checkAborted(signal);
      const queryId = params.query_id ?? randomUUID();

      if ('values' in params) {
        await execInsertWithValues(handle, params);
        // An INSERT's response body is empty, but the real client still
        // hands back a readable stream the caller is expected to drain.
        return {
          stream: Readable.from([]),
          query_id: queryId,
          response_headers: {},
        } as unknown as ExecResult<unknown>;
      }

      if (params.clickhouse_settings?.default_format === 'JSONEachRow') {
        const { default_format, ...settings } = params.clickhouse_settings;
        const sql =
          `${buildParamSetPrefix(params.query_params)}${params.query}` +
          renderSettingsClause(settings);
        const output = run(sql, default_format);
        checkAborted(signal);
        return {
          stream: Readable.from([Buffer.from(output)]),
          query_id: queryId,
          response_headers: {},
        };
      }

      // The ArrowStream path takes settings like every other one. Dropping
      // them here left `output_format_arrow_compression_method` unset, so chDB
      // applied its `lz4_frame` default and this shim was the only thing in the
      // system returning framed Arrow — see `ARROW_STREAM_SETTINGS`.
      const sql =
        `${buildParamSetPrefix(params.query_params)}${assertArrowExecQuery(params.query)}` +
        renderSettingsClause(params.clickhouse_settings);
      const bytes = await runChDBArrowQuery(handle, sql, signal);

      // Return a Node `Readable` (not a bare async generator) so callers
      // that use `.pipe()` / `.destroy()` — as the real
      // `@clickhouse/client` exec result.stream supports — work
      // unchanged. Readable is itself async-iterable, so the
      // `for await (const chunk of result.stream)` consumer in
      // `create_clickhouse_db_runtime.ts` keeps working.
      const stream = Readable.from([bytes]);
      return {
        stream,
        query_id: queryId,
        response_headers: {},
      } as unknown as ExecResult<unknown>;
    },

    async ping(_params?: Parameters<ClickHouseClientLike['ping']>[0]): Promise<PingResult> {
      ensureOpen();
      try {
        runChDB(handle, 'SELECT 1', 'JSONEachRow');
        return { success: true } as PingResult;
      } catch (error) {
        return { success: false, error: error as Error } as unknown as PingResult;
      }
    },

    async close(): Promise<void> {
      // Sessions are cached per worker and reclaimed on process exit
      // (see chdb_session_registry.ts); per-client close just marks
      // this wrapper unusable.
      closed = true;
    },
  };

  return client as unknown as ClickHouseClientLike;
}
