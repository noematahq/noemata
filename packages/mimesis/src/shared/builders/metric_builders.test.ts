import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { describe, expect, it } from 'vitest';
import { mimesis } from '../mimesis.ts';

const T0 = 1_700_000_000_000;

function scope() {
  return mimesis({ seed: 0 })
    .resource({ [ATTR_SERVICE_NAME]: 'orders' })
    .scope({ name: 'orders.metrics' });
}

describe('SumBuilder', () => {
  it('counter() defaults to monotonic cumulative', () => {
    const [env] = scope()
      .counter({ name: 'http.server.requests', unit: '1' })
      .point(T0)
      .value(123)
      .attributes({ 'http.method': 'GET' })
      .serialize();
    if (!('sum' in env)) throw new Error('expected sum envelope');
    expect(env.sum.metric.isMonotonic).toBe(true);
    expect(env.sum.metric.aggregationTemporality).toBe('cumulative');
    expect(env.sum.metric.name).toBe('http.server.requests');
    expect(env.sum.point.value).toBe(123);
    expect(env.sum.point.attributes).toEqual({ 'http.method': 'GET' });
    expect(env.sum.point.timeUnixNano).toBe(BigInt(T0) * 1_000_000n);
    expect(env.sum.point.startTimeUnixNano).toBe(env.sum.point.timeUnixNano);
  });

  it('upDownCounter() is non-monotonic', () => {
    const [env] = scope().upDownCounter({ name: 'queue.depth' }).point(T0).value(-1).serialize();
    if (!('sum' in env)) throw new Error('expected sum envelope');
    expect(env.sum.metric.isMonotonic).toBe(false);
  });

  it('explicit start time differs from observation time for deltas', () => {
    const [env] = scope()
      .sum({ name: 'm', isMonotonic: true, aggregationTemporality: 'delta' })
      .point(T0 + 30_000)
      .start(T0)
      .value(5)
      .serialize();
    if (!('sum' in env)) throw new Error('expected sum envelope');
    expect(env.sum.point.startTimeUnixNano).toBe(BigInt(T0) * 1_000_000n);
    expect(env.sum.point.timeUnixNano).toBe(BigInt(T0 + 30_000) * 1_000_000n);
  });
});

describe('GaugeBuilder', () => {
  it('emits a gauge envelope', () => {
    const [env] = scope()
      .gauge({ name: 'system.cpu.utilization', unit: '1' })
      .point(T0)
      .value(0.42)
      .attributes({ cpu: '0' })
      .serialize();
    if (!('gauge' in env)) throw new Error('expected gauge envelope');
    expect(env.gauge.metric.name).toBe('system.cpu.utilization');
    expect(env.gauge.point.value).toBe(0.42);
  });
});

describe('HistogramBuilder', () => {
  it('observe() places values in the correct buckets and accumulates count/sum/min/max', () => {
    const [env] = scope()
      .histogram({ name: 'http.server.duration', unit: 'ms', bounds: [10, 50, 100] })
      .point(T0)
      .observe(5)
      .observe(50)
      .observe(75)
      .observe(200)
      .serialize();
    if (!('histogram' in env)) throw new Error('expected histogram envelope');
    expect(env.histogram.point.bucketCounts).toEqual([1n, 1n, 1n, 1n]);
    expect(env.histogram.point.count).toBe(4n);
    expect(env.histogram.point.sum).toBe(330);
    expect(env.histogram.point.min).toBe(5);
    expect(env.histogram.point.max).toBe(200);
    expect(env.histogram.point.explicitBounds).toEqual([10, 50, 100]);
  });

  it('observations(arr) is equivalent to repeated observe()', () => {
    const a = scope()
      .histogram({ name: 'm', bounds: [1, 10] })
      .point(T0)
      .observations([0.5, 1, 5, 11])
      .serialize();
    const b = scope()
      .histogram({ name: 'm', bounds: [1, 10] })
      .point(T0)
      .observe(0.5)
      .observe(1)
      .observe(5)
      .observe(11)
      .serialize();
    if (!('histogram' in a[0]) || !('histogram' in b[0])) throw new Error();
    expect(a[0].histogram.point.bucketCounts).toEqual(b[0].histogram.point.bucketCounts);
    expect(a[0].histogram.point.count).toBe(b[0].histogram.point.count);
    expect(a[0].histogram.point.sum).toBe(b[0].histogram.point.sum);
  });

  it('bucketCounts(arr) accepts explicit synthetic shape', () => {
    const [env] = scope()
      .histogram({ name: 'm', bounds: [10, 50, 100] })
      .point(T0)
      .count(1000n)
      .sum(35_000)
      .bucketCounts([100n, 400n, 300n, 200n])
      .min(0.5)
      .max(987)
      .serialize();
    if (!('histogram' in env)) throw new Error('expected histogram envelope');
    expect(env.histogram.point.count).toBe(1000n);
    expect(env.histogram.point.bucketCounts).toEqual([100n, 400n, 300n, 200n]);
    expect(env.histogram.point.min).toBe(0.5);
    expect(env.histogram.point.max).toBe(987);
  });

  it('rejects non-ascending bounds', () => {
    expect(() => scope().histogram({ name: 'm', bounds: [10, 5] })).toThrow(/strictly ascending/);
    expect(() => scope().histogram({ name: 'm', bounds: [10, 10] })).toThrow(/strictly ascending/);
  });

  it('rejects bucketCounts of the wrong length', () => {
    expect(() =>
      scope()
        .histogram({ name: 'm', bounds: [1, 2] })
        .point(T0)
        .bucketCounts([1n, 2n]),
    ).toThrow(/bucketCounts length/);
  });
});

describe('Exemplars', () => {
  it('SumPointBuilder.exemplar attaches with default time from point', () => {
    const [env] = scope()
      .counter({ name: 'c' })
      .point(T0)
      .value(5)
      .exemplar({ value: 5, traceId: 'aabb', spanId: 'ccdd' })
      .serialize();
    if (!('sum' in env)) throw new Error('expected sum envelope');
    expect(env.sum.point.exemplars).toEqual([
      {
        filteredAttributes: {},
        timeUnixNano: BigInt(T0) * 1_000_000n,
        value: 5,
        traceId: 'aabb',
        spanId: 'ccdd',
      },
    ]);
  });

  it('HistogramPointBuilder.exemplar can override time + filteredAttributes', () => {
    const [env] = scope()
      .histogram({ name: 'h', bounds: [1, 2] })
      .point(T0)
      .observe(1.5)
      .exemplar({
        value: 1.5,
        timeUnixNano: T0 + 10,
        filteredAttributes: { tier: 'gold' },
        traceId: 'aa',
        spanId: 'bb',
      })
      .serialize();
    if (!('histogram' in env)) throw new Error('expected histogram envelope');
    expect(env.histogram.point.exemplars).toHaveLength(1);
    const [ex] = env.histogram.point.exemplars!;
    expect(ex.timeUnixNano).toBe(BigInt(T0 + 10) * 1_000_000n);
    expect(ex.filteredAttributes).toEqual({ tier: 'gold' });
  });

  it('GaugePointBuilder.exemplar accumulates multiple samples', () => {
    const [env] = scope()
      .gauge({ name: 'g' })
      .point(T0)
      .value(0.5)
      .exemplar({ value: 0.4 })
      .exemplar({ value: 0.6 })
      .serialize();
    if (!('gauge' in env)) throw new Error('expected gauge envelope');
    expect(env.gauge.point.exemplars?.map((e) => e.value)).toEqual([0.4, 0.6]);
  });
});

describe('ExpHistogramBuilder', () => {
  it('emits an exp histogram envelope with positive and negative sides', () => {
    const [env] = scope()
      .expHistogram({ name: 'd', unit: 'ms' })
      .point(T0)
      .scale(5)
      .count(1000n)
      .sum(45000)
      .zeroCount(10n)
      .positive(0, [100n, 200n, 300n, 200n, 100n, 50n])
      .negative(0, [])
      .min(0.5)
      .max(987)
      .serialize();
    if (!('expHistogram' in env)) throw new Error('expected expHistogram envelope');
    expect(env.expHistogram.metric.name).toBe('d');
    expect(env.expHistogram.metric.aggregationTemporality).toBe('cumulative');
    expect(env.expHistogram.point.scale).toBe(5);
    expect(env.expHistogram.point.count).toBe(1000n);
    expect(env.expHistogram.point.zeroCount).toBe(10n);
    expect(env.expHistogram.point.positiveBucketCounts).toEqual([
      100n,
      200n,
      300n,
      200n,
      100n,
      50n,
    ]);
    expect(env.expHistogram.point.negativeBucketCounts).toEqual([]);
    expect(env.expHistogram.point.min).toBe(0.5);
    expect(env.expHistogram.point.max).toBe(987);
  });
});

describe('SummaryBuilder', () => {
  it('accumulates quantile/value samples', () => {
    const [env] = scope()
      .summary({ name: 'd', unit: 'ms' })
      .point(T0)
      .count(1000n)
      .sum(45000)
      .quantile(0.5, 100)
      .quantile(0.95, 350)
      .quantile(0.99, 500)
      .serialize();
    if (!('summary' in env)) throw new Error('expected summary envelope');
    expect(env.summary.point.count).toBe(1000n);
    expect(env.summary.point.sum).toBe(45000);
    expect(env.summary.point.quantileValues).toEqual([
      { quantile: 0.5, value: 100 },
      { quantile: 0.95, value: 350 },
      { quantile: 0.99, value: 500 },
    ]);
  });

  it('quantileValues(arr) replaces the set', () => {
    const [env] = scope()
      .summary({ name: 'd' })
      .point(T0)
      .quantile(0.5, 100)
      .quantileValues([{ quantile: 0.9, value: 300 }])
      .serialize();
    if (!('summary' in env)) throw new Error();
    expect(env.summary.point.quantileValues).toEqual([{ quantile: 0.9, value: 300 }]);
  });

  it('rejects quantiles outside [0, 1]', () => {
    expect(() => scope().summary({ name: 'd' }).point(T0).quantile(-0.1, 0)).toThrow(/\[0, 1\]/);
    expect(() => scope().summary({ name: 'd' }).point(T0).quantile(1.5, 0)).toThrow(/\[0, 1\]/);
  });
});
