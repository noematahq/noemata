import type { Attributes, Span } from '@opentelemetry/api';
import type { DBWork } from '@noemata/std/db_work.ts';
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_SYSTEM_NAME,
  ATTR_ERROR_TYPE,
  ATTR_NOEMATA_COMPONENT,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_MEMORY_USAGE,
  ATTR_NOEMATA_DB_QUERY_KIND,
  ATTR_NOEMATA_DB_READ_BYTES,
  ATTR_NOEMATA_DB_READ_ROWS,
  ATTR_NOEMATA_DB_RESULT_BYTES,
  ATTR_NOEMATA_DB_RESULT_ROWS,
  ATTR_NOEMATA_DB_SERVER_ELAPSED,
  ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ,
  ATTR_NOEMATA_DB_WRITTEN_BYTES,
  ATTR_NOEMATA_DB_WRITTEN_ROWS,
} from '../semconv.ts';
import { activeComponent } from '../tracing/component_context.ts';
import { getMeter } from './get_meter.ts';
import {
  METER_SCOPE_DB,
  METRIC_DB_CACHE_BYTES,
  METRIC_DB_CACHE_ENTRIES,
  METRIC_DB_CACHE_EVICTIONS,
  METRIC_DB_CLIENT_OPERATION_COUNT,
  METRIC_DB_CLIENT_OPERATION_DURATION,
  METRIC_DB_CLIENT_REQUEST_BYTES,
  METRIC_DB_CLIENT_RESPONSE_BYTES,
  METRIC_DB_CLIENT_RESPONSE_ROWS,
  METRIC_DB_SERVER_DURATION,
  METRIC_DB_SERVER_READ_BYTES,
  METRIC_DB_SERVER_WRITTEN_BYTES,
  SECONDS_BUCKET_BOUNDARIES,
} from './metric_names.ts';

const meter = getMeter(METER_SCOPE_DB);

/**
 * The database client instruments, created once and shared by every path that
 * issues a statement — the frame engine, the instrumented raw client the file
 * store and coordinator use — so one statement anywhere lands in the same
 * series. Handles are memoized; the instruments resolve on first record.
 */
export const dbClientMetrics = {
  operationDuration: meter.histogram(METRIC_DB_CLIENT_OPERATION_DURATION, {
    description: 'Duration of a database client operation',
    unit: 's',
    advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES },
  }),
  operationCount: meter.counter(METRIC_DB_CLIENT_OPERATION_COUNT, {
    description: 'Count of database client operations',
  }),
  responseRows: meter.histogram(METRIC_DB_CLIENT_RESPONSE_ROWS, {
    description: 'Rows returned by a database client operation',
    unit: '{row}',
  }),
  requestBytes: meter.counter(METRIC_DB_CLIENT_REQUEST_BYTES, {
    description: 'Bytes sent to the database per statement, where known before sending',
    unit: 'By',
  }),
  responseBytes: meter.counter(METRIC_DB_CLIENT_RESPONSE_BYTES, {
    description: 'Decoded response bytes received from the database',
    unit: 'By',
  }),
  serverReadBytes: meter.counter(METRIC_DB_SERVER_READ_BYTES, {
    description: 'Bytes the database read to answer statements',
    unit: 'By',
  }),
  serverWrittenBytes: meter.counter(METRIC_DB_SERVER_WRITTEN_BYTES, {
    description: 'Bytes the database wrote for statements',
    unit: 'By',
  }),
  serverDuration: meter.counter(METRIC_DB_SERVER_DURATION, {
    description: 'Server-side wall time statements took',
    unit: 's',
  }),
  cacheEntries: meter.upDownCounter(METRIC_DB_CACHE_ENTRIES, {
    description: 'Results the query cache retains',
    unit: '{result}',
  }),
  cacheBytes: meter.upDownCounter(METRIC_DB_CACHE_BYTES, {
    description: 'Bytes of results retained by the query cache',
    unit: 'By',
  }),
  cacheEvictions: meter.counter(METRIC_DB_CACHE_EVICTIONS, {
    description: 'Results the query cache dropped or refused',
    unit: '{result}',
  }),
};

/**
 * The low-cardinality attribute set the database client metrics share: the
 * system, the operation, the query kind, the component the statement ran on
 * behalf of, and — the engine's paths only — how the cache served it.
 * `error.type` follows the OTel convention: present only when the operation
 * failed. Never identifiers or statement text.
 */
export function dbClientMetricAttributes(options: {
  system: string;
  operation: string | undefined;
  work: DBWork;
  cache?: string;
  errorType?: string;
}): Attributes {
  const component = activeComponent();
  return {
    [ATTR_DB_SYSTEM_NAME]: options.system,
    ...(options.operation ? { [ATTR_DB_OPERATION_NAME]: options.operation } : {}),
    [ATTR_NOEMATA_DB_QUERY_KIND]: options.work.kind,
    ...(component !== undefined ? { [ATTR_NOEMATA_COMPONENT]: component } : {}),
    ...(options.cache !== undefined ? { [ATTR_NOEMATA_DB_CACHE]: options.cache } : {}),
    ...(options.errorType ? { [ATTR_ERROR_TYPE]: options.errorType } : {}),
  };
}

/** What a database reports about a statement it executed; ClickHouse's `X-ClickHouse-Summary`, parsed. */
export interface DBServerSummary {
  readRows?: number;
  readBytes?: number;
  writtenRows?: number;
  writtenBytes?: number;
  totalRowsToRead?: number;
  resultRows?: number;
  resultBytes?: number;
  serverElapsedS?: number;
  memoryUsage?: number;
}

/**
 * Stamp a statement's server summary on its span and add its scan, write and
 * server-time totals to the per-component counters. Call it once per executed
 * statement — a cache-served read replays the execution's summary, and adding
 * that again would count one scan twice.
 */
export function recordDBServerSummary(
  span: Span,
  summary: DBServerSummary | undefined,
  attributes: Attributes,
): void {
  if (!summary) {
    return;
  }
  if (summary.readRows !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_READ_ROWS, summary.readRows);
  }
  if (summary.readBytes !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_READ_BYTES, summary.readBytes);
    dbClientMetrics.serverReadBytes.add(summary.readBytes, attributes);
  }
  if (summary.writtenRows !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_WRITTEN_ROWS, summary.writtenRows);
  }
  if (summary.writtenBytes !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_WRITTEN_BYTES, summary.writtenBytes);
    dbClientMetrics.serverWrittenBytes.add(summary.writtenBytes, attributes);
  }
  if (summary.totalRowsToRead !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ, summary.totalRowsToRead);
  }
  if (summary.resultRows !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_RESULT_ROWS, summary.resultRows);
  }
  if (summary.resultBytes !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_RESULT_BYTES, summary.resultBytes);
  }
  if (summary.serverElapsedS !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_SERVER_ELAPSED, summary.serverElapsedS);
    dbClientMetrics.serverDuration.add(summary.serverElapsedS, attributes);
  }
  if (summary.memoryUsage !== undefined) {
    span.setAttribute(ATTR_NOEMATA_DB_MEMORY_USAGE, summary.memoryUsage);
  }
}
