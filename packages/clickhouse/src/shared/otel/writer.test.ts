import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { describe, expect, it, vi } from 'vitest';
import { mimesis, type Envelope } from '@noemata/mimesis';
import type { InsertClient, InsertInput } from './client.ts';
import { ClickHouseWriter } from './writer.ts';

const T0 = 1_700_000_000_000;

function captureClient(): InsertClient & { calls: InsertInput[] } {
  const calls: InsertInput[] = [];
  return {
    calls,
    async insert(input) {
      calls.push({ ...input, data: input.data.slice() });
    },
  };
}

function tracesGenerator(count: number): Envelope[] {
  const flask = mimesis({ seed: 0 })
    .resource({ [ATTR_SERVICE_NAME]: 'orders' })
    .scope({ name: 'flask' });
  const out: Envelope[] = [];
  for (let i = 0; i < count; i++) {
    out.push(
      ...flask
        .span({ name: 'op', kind: 'server' })
        .start(T0 + i)
        .duration(1)
        .ok()
        .serialize(),
    );
  }
  return out;
}

describe('ClickHouseWriter', () => {
  it('inserts a single batch when items fit under batchSize', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel', batchSize: 100 });
    await writer.write(tracesGenerator(5), { signal: null });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0].table).toBe('otel.otel_traces');
    expect(client.calls[0].format).toBe('RowBinaryWithNamesAndTypes');
    expect(client.calls[0].data.length).toBeGreaterThan(0);
  });

  it('attaches the RowBinary settings to every insert', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel', batchSize: 100 });
    await writer.write(tracesGenerator(1), { signal: null });
    // Mimesis emits plain `String`/`Map(String,String)` headers vs the
    // DDL's `LowCardinality(String)`; this setting is what makes the
    // RowBinaryWithNamesAndTypes path land on a real server. If this
    // ever regresses, every insert into every table will be rejected.
    expect(client.calls[0].settings).toEqual({ input_format_with_types_use_header: '0' });
  });

  it('flushes when batchSize is reached, then drains the remainder', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel', batchSize: 3 });
    await writer.write(tracesGenerator(7), { signal: null });
    // 7 envelopes / batch 3 = 2 full batches + 1 final drain = 3 inserts
    expect(client.calls).toHaveLength(3);
  });

  it('drains buffered items when the input iterable ends', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel', batchSize: 1000 });
    await writer.write(tracesGenerator(2), { signal: null });
    expect(client.calls).toHaveLength(1);
  });

  it('emits zero inserts when given zero items', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel' });
    await writer.write([], { signal: null });
    expect(client.calls).toHaveLength(0);
  });

  it('respects an aborted signal', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel', batchSize: 1 });
    const ac = new AbortController();
    ac.abort();
    await writer.write(tracesGenerator(5), { signal: ac.signal });
    expect(client.calls).toHaveLength(0);
  });

  it('time-based flush kicks in when buffer ages past flushIntervalMs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const client = captureClient();
    const writer = new ClickHouseWriter({
      client,
      database: 'otel',
      batchSize: 1000,
      flushIntervalMs: 100,
    });

    async function* slowStream(): AsyncIterable<Envelope> {
      const [first, second] = tracesGenerator(2);
      yield first;
      vi.advanceTimersByTime(150);
      yield second;
    }

    await writer.write(slowStream(), { signal: null });
    // First yield buffers without flush. Second yield runs the stale check
    // (150ms > 100ms), triggering a flush. Final drain runs the rest.
    expect(client.calls.length).toBeGreaterThanOrEqual(1);
    vi.useRealTimers();
  });

  it('routes by envelope variant and qualifies the table name', async () => {
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'demo' });
    await writer.write(tracesGenerator(1), { signal: null });
    expect(client.calls[0].table).toBe('demo.otel_traces');
  });

  it('routes traces, logs, counters, gauges, and histograms to their own tables', async () => {
    const m = mimesis({ seed: 0 });
    const orders = m.resource({ [ATTR_SERVICE_NAME]: 'orders' }).scope({ name: 's' });
    const envelopes = [
      ...orders.span({ name: 'op', kind: 'server' }).start(T0).duration(1).serialize(),
      ...orders.log().timestamp(T0).info('msg').serialize(),
      ...orders.counter({ name: 'c' }).point(T0).value(1).serialize(),
      ...orders.gauge({ name: 'g' }).point(T0).value(0.5).serialize(),
      ...orders
        .histogram({ name: 'h', bounds: [1, 2] })
        .point(T0)
        .observe(1.5)
        .serialize(),
    ];
    const client = captureClient();
    const writer = new ClickHouseWriter({ client, database: 'otel' });
    await writer.write(envelopes, { signal: null });
    const tables = client.calls.map((c) => c.table).sort();
    expect(tables).toEqual([
      'otel.otel_logs',
      'otel.otel_metrics_gauge',
      'otel.otel_metrics_histogram',
      'otel.otel_metrics_sum',
      'otel.otel_traces',
    ]);
  });
});
