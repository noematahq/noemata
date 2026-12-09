import type {
  Envelope,
  ExpHistogramEnvelope,
  GaugeEnvelope,
  HistogramEnvelope,
  LogEnvelope,
  SumEnvelope,
  SummaryEnvelope,
  TraceEnvelope,
  Writer,
  WriteOptions,
} from '@noemata/mimesis';
import type { TableKey } from './table_names.ts';
import { TABLE_NAMES } from './table_names.ts';
import type { InsertClient } from './client.ts';
import { EXP_HISTOGRAM_COLUMNS } from './encoders/exp_histogram.ts';
import { GAUGE_COLUMNS } from './encoders/gauge.ts';
import { HISTOGRAM_COLUMNS } from './encoders/histogram.ts';
import { LOGS_COLUMNS } from './encoders/logs.ts';
import { SUM_COLUMNS } from './encoders/sum.ts';
import { SUMMARY_COLUMNS } from './encoders/summary.ts';
import { TRACES_COLUMNS } from './encoders/traces.ts';
import { encodeBatch } from './row_binary.ts';

const FORMAT = 'RowBinaryWithNamesAndTypes';

/**
 * Settings applied to every insert.
 *
 * `input_format_with_types_use_header = 0` tells ClickHouse to ignore
 * the column-type names declared in the RowBinaryWithNamesAndTypes
 * header and bind to the destination by name+coercion instead. Mimesis
 * currently emits plain `String` / `Map(String, String)` headers but
 * the OTel exporter DDL uses `LowCardinality(String)` / `Map(LC, String)`
 * — under the default strict check the server rejects the insert.
 *
 * TODO: emit the LowCardinality wire encoding (dictionary header per
 * batch) so this setting can be dropped and header types match the DDL
 * verbatim.
 */
const ROW_BINARY_SETTINGS: Readonly<Record<string, string>> = Object.freeze({
  input_format_with_types_use_header: '0',
});

export interface ClickHouseWriterOptions {
  client: InsertClient;
  /** Database name (used to qualify table names: `{database}.otel_traces`). */
  database: string;
  /** Maximum envelopes per table per insert. Default 1000. */
  batchSize?: number;
  /**
   * Minimum interval between flushes for a non-full buffer. Checked
   * after each pulled envelope (not via a wall-clock timer), so an idle
   * stream will not auto-flush — the next item or stream close triggers
   * it. Default 1000ms.
   */
  flushIntervalMs?: number;
}

interface BufferState {
  envelopes: Envelope[];
  oldestMs: number;
}

export class ClickHouseWriter implements Writer {
  private readonly _client: InsertClient;
  private readonly _database: string;
  private readonly _batchSize: number;
  private readonly _flushIntervalMs: number;
  private readonly _buffers: Map<TableKey, BufferState>;

  constructor(options: ClickHouseWriterOptions) {
    this._client = options.client;
    this._database = options.database;
    this._batchSize = options.batchSize ?? 1000;
    this._flushIntervalMs = options.flushIntervalMs ?? 1000;
    this._buffers = new Map();
  }

  async write(
    items: AsyncIterable<Envelope> | Iterable<Envelope>,
    options: WriteOptions,
  ): Promise<void> {
    try {
      for await (const item of items) {
        if (options.signal?.aborted) {
          return;
        }
        const key = routeKey(item);
        const buffer = this._getBuffer(key);
        buffer.envelopes.push(item);
        if (buffer.envelopes.length >= this._batchSize) {
          await this._flush(key);
        } else if (Date.now() - buffer.oldestMs >= this._flushIntervalMs) {
          // Only check the buffer we just touched. Other tables flush
          // when their next item arrives or at the final drain — this
          // keeps the per-pull cost O(1) rather than O(tables).
          await this._flush(key);
        }
      }
    } finally {
      await this._flushAll();
    }
  }

  private _getBuffer(key: TableKey): BufferState {
    let buffer = this._buffers.get(key);
    if (buffer === undefined) {
      buffer = { envelopes: [], oldestMs: Date.now() };
      this._buffers.set(key, buffer);
    } else if (buffer.envelopes.length === 0) {
      buffer.oldestMs = Date.now();
    }
    return buffer;
  }

  private async _flush(key: TableKey): Promise<void> {
    const buffer = this._buffers.get(key);
    if (buffer === undefined || buffer.envelopes.length === 0) {
      return;
    }
    const batch = buffer.envelopes.splice(0, buffer.envelopes.length);
    buffer.oldestMs = Date.now();
    const data = encodeForTable(key, batch);
    await this._client.insert({
      table: `${this._database}.${TABLE_NAMES[key]}`,
      format: FORMAT,
      data,
      settings: ROW_BINARY_SETTINGS,
    });
  }

  private async _flushAll(): Promise<void> {
    for (const key of this._buffers.keys()) {
      await this._flush(key);
    }
  }
}

function routeKey(envelope: Envelope): TableKey {
  if ('trace' in envelope) {
    return 'traces';
  }
  if ('log' in envelope) {
    return 'logs';
  }
  if ('sum' in envelope) {
    return 'metricsSum';
  }
  if ('gauge' in envelope) {
    return 'metricsGauge';
  }
  if ('histogram' in envelope) {
    return 'metricsHistogram';
  }
  if ('expHistogram' in envelope) {
    return 'metricsExpHistogram';
  }
  if ('summary' in envelope) {
    return 'metricsSummary';
  }
  throw new Error(`Unknown envelope variant: ${JSON.stringify(envelope satisfies never)}`);
}

// Buffers are homogenous by construction (see `routeKey`), so we can
// extract the typed row in one pass without re-discriminating per item.
function encodeForTable(key: TableKey, envelopes: readonly Envelope[]): Uint8Array {
  switch (key) {
    case 'traces':
      return encodeBatch(
        TRACES_COLUMNS,
        envelopes.map((env) => (env as { trace: TraceEnvelope }).trace),
      );
    case 'logs':
      return encodeBatch(
        LOGS_COLUMNS,
        envelopes.map((env) => (env as { log: LogEnvelope }).log),
      );
    case 'metricsSum':
      return encodeBatch(
        SUM_COLUMNS,
        envelopes.map((env) => (env as { sum: SumEnvelope }).sum),
      );
    case 'metricsGauge':
      return encodeBatch(
        GAUGE_COLUMNS,
        envelopes.map((env) => (env as { gauge: GaugeEnvelope }).gauge),
      );
    case 'metricsHistogram':
      return encodeBatch(
        HISTOGRAM_COLUMNS,
        envelopes.map((env) => (env as { histogram: HistogramEnvelope }).histogram),
      );
    case 'metricsExpHistogram':
      return encodeBatch(
        EXP_HISTOGRAM_COLUMNS,
        envelopes.map((env) => (env as { expHistogram: ExpHistogramEnvelope }).expHistogram),
      );
    case 'metricsSummary':
      return encodeBatch(
        SUMMARY_COLUMNS,
        envelopes.map((env) => (env as { summary: SummaryEnvelope }).summary),
      );
  }
}
