import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mimesis, type Writer } from '@noemata/mimesis';
import type { TableKey } from '../table_names.ts';

const T0 = 1_700_000_000_000;

interface OtelSinkTestContext {
  /**
   * The {@link Writer} under test, persisting into a freshly-provisioned
   * schema (every signal table created from this package's DDL). Writing an
   * envelope MUST be observable through {@link selectOne}.
   */
  writer: Writer;
  /**
   * Read a single row's named columns back from a signal table. `columns`
   * is interpolated verbatim into `SELECT <columns> FROM <table> LIMIT 1`,
   * so callers may use backticked nested-column syntax
   * (e.g. `` `ValueAtQuantiles.Value` ``). The implementation resolves the
   * physical table via `TABLE_NAMES[table]` against its provisioned
   * database and returns the row decoded from `JSONEachRow`.
   */
  selectOne<T>(table: TableKey, columns: string): Promise<T>;
  /** Tear down the provisioned schema / release the database session. */
  dispose?: () => Promise<void>;
}

export interface RunOtelSinkContractTestsOptions {
  /**
   * Produce a fresh `(writer, schema)` context for each test. The schema
   * MUST be empty and contain every OTel signal table; `writer` MUST insert
   * into that schema and its writes MUST be visible to `selectOne`.
   */
  create: () => Promise<OtelSinkTestContext>;
}

/**
 * Contract tests every ClickHouse-compatible OTel sink MUST satisfy: a
 * round-trip per signal (trace, log, and each metric kind) that encodes a
 * synthetic envelope, writes it through the {@link Writer}, and reads the
 * persisted row back to assert the wire mapping (column names, value
 * coercions, status/temporality enums, nested arrays).
 *
 * Database implementations import this and invoke it with their own factory:
 *
 * ```ts
 * runOtelSinkContractTests({
 *   create: async () => ({ writer, selectOne, dispose }),
 * });
 * ```
 *
 * The suite is engine-agnostic: integer columns (`UInt64`) come back as
 * strings over real ClickHouse's HTTP JSON and as numbers from chDB, so
 * count-like values are compared through {@link asString}.
 */
export function runOtelSinkContractTests(options: RunOtelSinkContractTestsOptions): void {
  describe('OTel ClickHouse sink contract', () => {
    let ctx: OtelSinkTestContext;

    beforeEach(async () => {
      ctx = await options.create();
    });

    afterEach(async () => {
      await ctx.dispose?.();
    });

    it('round-trips a trace span', async () => {
      const flask = mimesis({ seed: 1 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'flask', version: '0.45b0' });
      const envs = flask
        .span({ name: 'GET /orders', kind: 'server' })
        .start(T0)
        .duration(120)
        .attributes({ 'http.request.method': 'GET' })
        .ok()
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        ServiceName: string;
        SpanName: string;
        SpanKind: string;
        Duration: string;
        StatusCode: string;
      }>('traces', 'ServiceName, SpanName, SpanKind, Duration, StatusCode');
      expect({ ...row, Duration: asString(row.Duration) }).toEqual({
        ServiceName: 'orders',
        SpanName: 'GET /orders',
        SpanKind: 'Server',
        Duration: '120000000',
        StatusCode: 'Ok',
      });
    });

    it('round-trips a log record', async () => {
      const envs = mimesis({ seed: 2 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'orders.app' })
        .log()
        .timestamp(T0)
        .info('Request completed')
        .attributes({ 'http.route': '/orders' })
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        ServiceName: string;
        SeverityText: string;
        SeverityNumber: number;
        Body: string;
      }>('logs', 'ServiceName, SeverityText, SeverityNumber, Body');
      expect(row).toEqual({
        ServiceName: 'orders',
        SeverityText: 'INFO',
        SeverityNumber: 9,
        Body: 'Request completed',
      });
    });

    it('round-trips a counter sum point', async () => {
      const envs = mimesis({ seed: 3 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'orders.metrics' })
        .counter({ name: 'http.server.requests', unit: '1' })
        .point(T0)
        .value(42)
        .attributes({ 'http.method': 'GET' })
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        ServiceName: string;
        MetricName: string;
        MetricUnit: string;
        Value: number;
        IsMonotonic: number;
        AggregationTemporality: number;
      }>(
        'metricsSum',
        'ServiceName, MetricName, MetricUnit, Value, IsMonotonic, AggregationTemporality',
      );
      expect(row).toEqual({
        ServiceName: 'orders',
        MetricName: 'http.server.requests',
        MetricUnit: '1',
        Value: 42,
        IsMonotonic: true,
        AggregationTemporality: 2,
      });
    });

    it('round-trips a gauge point', async () => {
      const envs = mimesis({ seed: 4 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'orders.metrics' })
        .gauge({ name: 'system.memory.used', unit: 'By' })
        .point(T0)
        .value(1024)
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        ServiceName: string;
        MetricName: string;
        MetricUnit: string;
        Value: number;
      }>('metricsGauge', 'ServiceName, MetricName, MetricUnit, Value');
      expect(row).toEqual({
        ServiceName: 'orders',
        MetricName: 'system.memory.used',
        MetricUnit: 'By',
        Value: 1024,
      });
    });

    it('round-trips a histogram point', async () => {
      const envs = mimesis({ seed: 5 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'orders.metrics' })
        .histogram({ name: 'http.server.duration', unit: 'ms', bounds: [10, 50, 100] })
        .point(T0)
        .observations([5, 25, 75, 200])
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        MetricName: string;
        Count: string;
        Sum: number;
        BucketCounts: string[];
        ExplicitBounds: number[];
        Min: number;
        Max: number;
      }>('metricsHistogram', 'MetricName, Count, Sum, BucketCounts, ExplicitBounds, Min, Max');
      expect(row.MetricName).toBe('http.server.duration');
      expect(asString(row.Count)).toBe('4');
      expect(row.Sum).toBe(305);
      expect(row.BucketCounts.map(asString)).toEqual(['1', '1', '1', '1']);
      expect(row.ExplicitBounds).toEqual([10, 50, 100]);
      expect(row.Min).toBe(5);
      expect(row.Max).toBe(200);
    });

    it('round-trips an exponential histogram point', async () => {
      const envs = mimesis({ seed: 6 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'orders.metrics' })
        .expHistogram({ name: 'http.duration', unit: 'ms' })
        .point(T0)
        .scale(5)
        .count(1000n)
        .sum(45_000)
        .zeroCount(10n)
        .positive(0, [100n, 200n, 300n, 200n, 100n, 50n])
        .negative(0, [])
        .min(0.5)
        .max(987)
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        MetricName: string;
        Count: string;
        Sum: number;
        Scale: number;
        ZeroCount: string;
        PositiveOffset: number;
        PositiveBucketCounts: string[];
        Min: number;
        Max: number;
      }>(
        'metricsExpHistogram',
        'MetricName, Count, Sum, Scale, ZeroCount, PositiveOffset, PositiveBucketCounts, Min, Max',
      );
      expect(row.MetricName).toBe('http.duration');
      expect(asString(row.Count)).toBe('1000');
      expect(row.Sum).toBe(45_000);
      expect(row.Scale).toBe(5);
      expect(asString(row.ZeroCount)).toBe('10');
      expect(row.PositiveOffset).toBe(0);
      expect(row.PositiveBucketCounts.map(asString)).toEqual([
        '100',
        '200',
        '300',
        '200',
        '100',
        '50',
      ]);
      expect(row.Min).toBe(0.5);
      expect(row.Max).toBe(987);
    });

    it('round-trips a summary point with quantile values', async () => {
      const envs = mimesis({ seed: 7 })
        .resource({ [ATTR_SERVICE_NAME]: 'orders' })
        .scope({ name: 'orders.metrics' })
        .summary({ name: 'http.duration', unit: 'ms' })
        .point(T0)
        .count(1000n)
        .sum(45_000)
        .quantile(0.5, 100)
        .quantile(0.95, 350)
        .quantile(0.99, 500)
        .serialize();
      await ctx.writer.write(envs, { signal: null });
      const row = await ctx.selectOne<{
        MetricName: string;
        Count: string;
        Sum: number;
        'ValueAtQuantiles.Quantile': number[];
        'ValueAtQuantiles.Value': number[];
      }>(
        'metricsSummary',
        'MetricName, Count, Sum, `ValueAtQuantiles.Quantile`, `ValueAtQuantiles.Value`',
      );
      expect(row.MetricName).toBe('http.duration');
      expect(asString(row.Count)).toBe('1000');
      expect(row.Sum).toBe(45_000);
      expect(row['ValueAtQuantiles.Quantile']).toEqual([0.5, 0.95, 0.99]);
      expect(row['ValueAtQuantiles.Value']).toEqual([100, 350, 500]);
    });
  });
}

/**
 * Real ClickHouse HTTP JSON serializes UInt64/Int64 as strings (to avoid
 * JS precision loss); chDB's JSON encoder returns them as numbers.
 * Normalize so the same assertion holds on both engines.
 */
function asString(value: unknown): string {
  return typeof value === 'bigint' || typeof value === 'number' ? String(value) : (value as string);
}
