import { describe, expect, it } from 'vitest';
import { collect } from '../stream/collect.ts';
import { isExpHistogram, isHistogram, isLog, isSum, isTrace } from '../writer/envelope.ts';
import { mixedSignals } from './mixed_signals.ts';
import { noisyNeighbor } from './noisy_neighbor.ts';
import { runScenario } from './run_scenario.ts';
import { serviceTopology } from './service_topology.ts';
import { simpleTrace } from './simple_trace.ts';

const T0 = 1_700_000_000_000;
const ONE_MINUTE = 60_000;

describe('runScenario', () => {
  it('produces a stable summary from simple_trace at a fixed seed', async () => {
    const items = await collect(
      runScenario(simpleTrace.run, {
        mode: { from: T0, to: T0 + ONE_MINUTE },
        seed: 42,
      }),
    );
    expect(items.length).toBeGreaterThan(0);
    const traces = items.filter(isTrace).map((e) => e.trace);
    expect(traces.length).toBe(items.length);
    const errored = traces.filter((t) => t.span.status.code === 'error').length;
    expect(errored).toBeGreaterThan(0);
    expect(errored).toBeLessThan(traces.length);
    expect(summarizeRoutes(traces.map((t) => t.span.name))).toMatchInlineSnapshot(`
      {
        "GET /health": 23,
        "GET /orders": 8,
        "GET /orders/:id": 8,
        "POST /orders": 1,
      }
    `);
  });

  it('is deterministic across runs with the same seed', async () => {
    const a = await collect(
      runScenario(simpleTrace.run, { mode: { from: T0, to: T0 + ONE_MINUTE }, seed: 7 }),
    );
    const b = await collect(
      runScenario(simpleTrace.run, { mode: { from: T0, to: T0 + ONE_MINUTE }, seed: 7 }),
    );
    expect(a.length).toBe(b.length);
    expect(a.filter(isTrace).map((e) => e.trace.span.traceId)).toEqual(
      b.filter(isTrace).map((e) => e.trace.span.traceId),
    );
  });

  it('different seeds produce different outputs', async () => {
    const a = await collect(
      runScenario(simpleTrace.run, { mode: { from: T0, to: T0 + ONE_MINUTE }, seed: 1 }),
    );
    const b = await collect(
      runScenario(simpleTrace.run, { mode: { from: T0, to: T0 + ONE_MINUTE }, seed: 2 }),
    );
    const aIds = a.filter(isTrace).map((e) => e.trace.span.traceId);
    const bIds = b.filter(isTrace).map((e) => e.trace.span.traceId);
    expect(new Set([...aIds, ...bIds]).size).toBeGreaterThan(aIds.length);
  });
});

describe('service_topology', () => {
  it('emits a 4-deep span chain per tick with each level on a different service', async () => {
    const items = await collect(
      runScenario(serviceTopology.run, { mode: { from: T0, to: T0 + 30_000 }, seed: 0 }),
    );
    const traces = items.filter(isTrace).map((e) => e.trace);
    expect(traces.length).toBeGreaterThan(0);
    // Each tick yields rate=10 traces × 4 spans = 40 envelopes per tick.
    expect(traces.length % 4).toBe(0);
    const services = new Set(traces.map((t) => t.resource.attributes['service.name'] as string));
    expect([...services].sort()).toEqual(['cart', 'frontend', 'inventory', 'orders']);
  });
});

describe('mixed_signals', () => {
  it('emits traces, logs, sum, histogram, and a separate gauge cadence', async () => {
    const items = await collect(
      runScenario(mixedSignals.run, { mode: { from: T0, to: T0 + ONE_MINUTE }, seed: 0 }),
    );
    expect(items.some(isTrace)).toBe(true);
    expect(items.some(isLog)).toBe(true);
    expect(items.some(isSum)).toBe(true);
    expect(items.some(isHistogram)).toBe(true);
    // No exp histogram in this scenario.
    expect(items.some(isExpHistogram)).toBe(false);
  });
});

describe('noisy_neighbor', () => {
  it('produces a spike pattern: error rate is higher inside the spike window', async () => {
    // Run for 10 minutes so we cover at least one spike + one calm window.
    const items = await collect(
      runScenario(noisyNeighbor.run, { mode: { from: T0, to: T0 + 10 * 60_000 }, seed: 0 }),
    );
    const traces = items.filter(isTrace).map((e) => e.trace);
    const spikeTraces = traces.filter((t) => t.span.attributes['noisy.spike'] === true);
    const calmTraces = traces.filter((t) => t.span.attributes['noisy.spike'] === false);
    const errorRate = (set: typeof traces): number =>
      set.length === 0 ? 0 : set.filter((t) => t.span.status.code === 'error').length / set.length;
    expect(spikeTraces.length).toBeGreaterThan(0);
    expect(calmTraces.length).toBeGreaterThan(0);
    expect(errorRate(spikeTraces)).toBeGreaterThan(errorRate(calmTraces));
  });
});

function summarizeRoutes(names: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of names) {
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}
