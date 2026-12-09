import {
  StreamableJSONFormats,
  type BaseQueryParams,
  type DataFormat,
  type StreamableJSONDataFormat,
} from '@clickhouse/client';
import { abortError } from '@noemata/std/abort.ts';
import type { DBWork } from '@noemata/std/db_work.ts';
import {
  dbClientMetricAttributes,
  dbClientMetrics,
  dbStatementTags,
  errorTypeOf,
  extractDbOperation,
  formatStatement,
  METER_SCOPE_DB,
  recordDBServerSummary,
  SpanKind,
  withActiveSpan,
  type Attributes,
  type DBStatementTags,
  type Span,
} from '@noemata/telemetry';
import {
  ATTR_DB_NAMESPACE,
  ATTR_ERROR_TYPE,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_RESPONSE_RETURNED_ROWS,
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_DB_REQUEST_BYTES,
  ATTR_NOEMATA_DB_RESPONSE_BYTES,
  DB_SYSTEM_CLICKHOUSE,
  workAttributes,
} from '@noemata/telemetry/semconv';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { parseClickHouseSummary } from '../../shared/db/clickhouse_summary.ts';

export interface InstrumentedClientOptions {
  /** The kind every statement through this client is issued as. */
  work: DBWork;
  /** The database the client is bound to, for `db.namespace`. */
  database: string;
  /**
   * Statement errors the caller handles as an outcome. Their spans keep
   * `error.type` but no error status, and they emit no exception log.
   */
  expectedError?: (error: unknown) => boolean;
}

/** Wraps a ClickHouse client with a client span and database metrics for each statement. */
export function instrumentClickHouseClient(
  client: ClickHouseClientLike,
  options: InstrumentedClientOptions,
): ClickHouseClientLike {
  const { work, database, expectedError } = options;

  function tagged<P extends BaseQueryParams>(params: P, tags: DBStatementTags): P {
    return {
      ...params,
      query_id: tags.queryId,
      clickhouse_settings: { ...params.clickhouse_settings, log_comment: tags.logComment },
      http_headers: { ...params.http_headers, ...tags.headers },
    };
  }

  async function traced<T>(
    sql: string,
    signal: AbortSignal | null,
    run: (span: Span, tags: DBStatementTags, attributes: () => Attributes) => Promise<T>,
  ): Promise<T> {
    const operation = extractDbOperation(sql);
    const statement = formatStatement(sql);
    const requestBytes = Buffer.byteLength(sql);
    const startedAt = performance.now();
    let errorType: string | undefined;
    const attributes = () =>
      dbClientMetricAttributes({ system: DB_SYSTEM_CLICKHOUSE, operation, work, errorType });
    return withActiveSpan(
      operation ?? 'clickhouse.statement',
      {
        scope: METER_SCOPE_DB,
        kind: SpanKind.CLIENT,
        expectedError,
        attributes: {
          [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE,
          [ATTR_DB_NAMESPACE]: database,
          ...workAttributes(work),
          ...(operation ? { [ATTR_DB_OPERATION_NAME]: operation } : {}),
          ...(statement ? { [ATTR_DB_QUERY_TEXT]: statement } : {}),
          [ATTR_NOEMATA_DB_REQUEST_BYTES]: requestBytes,
        },
      },
      async (span) => {
        // Apply statement tags to the span. The HTTP request inherits its trace context.
        const tags = dbStatementTags(work);
        try {
          return await run(span, tags, attributes);
        } catch (error) {
          // The driver rejects an aborted request with a plain `Error`; the
          // signal is the authoritative discriminator.
          if (signal?.aborted) {
            throw abortError();
          }
          errorType = errorTypeOf(error);
          span.setAttribute(ATTR_ERROR_TYPE, errorType);
          throw error;
        } finally {
          const labels = attributes();
          dbClientMetrics.operationDuration.record((performance.now() - startedAt) / 1000, labels);
          dbClientMetrics.operationCount.add(1, labels);
          dbClientMetrics.requestBytes.add(requestBytes, labels);
        }
      },
    );
  }

  return {
    async query(params) {
      return traced(params.query, params.abort_signal ?? null, async (span, tags, attributes) => {
        const result = await client.query(tagged(params, tags));
        recordDBServerSummary(span, parseClickHouseSummary(result.response_headers), attributes());
        return bufferedResultSet(result, params.format ?? 'JSON', span, attributes);
      });
    },
    async insert(params) {
      const format = params.format ?? 'JSONCompactEachRow';
      const sql = `INSERT INTO ${params.table} FORMAT ${format}`;
      return traced(sql, params.abort_signal ?? null, async (span, tags, attributes) => {
        const result = await client.insert(tagged(params, tags));
        recordDBServerSummary(span, parseClickHouseSummary(result.response_headers), attributes());
        return result;
      });
    },
    async command(params) {
      return traced(params.query, params.abort_signal ?? null, async (span, tags, attributes) => {
        const result = await client.command(tagged(params, tags));
        recordDBServerSummary(span, parseClickHouseSummary(result.response_headers), attributes());
        return result;
      });
    },
    async exec(params) {
      return traced(params.query, params.abort_signal ?? null, async (span, tags, attributes) => {
        const result = await client.exec(tagged(params, tags));
        recordDBServerSummary(span, parseClickHouseSummary(result.response_headers), attributes());
        return result;
      });
    },
    ping: (params) => client.ping(params),
    close: () => client.close(),
  };
}

type ResultSetOf = Awaited<ReturnType<ClickHouseClientLike['query']>>;
type ResultRow = { text: string; json(): unknown };

function isStreamableJSONFormat(format: DataFormat): format is StreamableJSONDataFormat {
  return (StreamableJSONFormats as readonly DataFormat[]).includes(format);
}

/** Buffers row-per-line JSON results, records response size and row count, and exposes `text()` and `json()`. */
async function bufferedResultSet(
  result: ResultSetOf,
  format: DataFormat,
  span: Span,
  attributes: () => Attributes,
): Promise<ResultSetOf> {
  if (!isStreamableJSONFormat(format)) {
    return result;
  }
  const rows: ResultRow[] = [];
  let bytes = 0;
  for await (const batch of result.stream() as AsyncIterable<ResultRow[]>) {
    for (const row of batch) {
      rows.push(row);
      bytes += Buffer.byteLength(row.text) + 1;
    }
  }
  span.setAttribute(ATTR_NOEMATA_DB_RESPONSE_BYTES, bytes);
  dbClientMetrics.responseBytes.add(bytes, attributes());
  span.setAttribute(ATTR_DB_RESPONSE_RETURNED_ROWS, rows.length);
  dbClientMetrics.responseRows.record(rows.length, attributes());
  const text = async () => rows.map((row) => `${row.text}\n`).join('');
  const json = async () => rows.map((row) => row.json());
  return new Proxy(result, {
    get(target, property, receiver) {
      if (property === 'text') {
        return text;
      }
      if (property === 'json') {
        return json;
      }
      if (property === 'stream') {
        return () => {
          throw new Error(
            'bufferedResultSet consumed the underlying stream; call .json() or .text() instead.',
          );
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
}
