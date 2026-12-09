import { describe, expect, it } from 'vitest';
import { summarizeCell } from './report.ts';
import type { BenchRun, BenchTarget, LighthouseMetrics } from './types.ts';

const TARGET: BenchTarget = {
  product: 'noemata',
  scenarioId: 'otel_overview',
  rangeLabel: '1h',
  url: 'https://localhost:3000/@frames/@opentelemetry',
  queryPathRegex: '/_proxy',
};

function metrics(over: Partial<LighthouseMetrics>): LighthouseMetrics {
  return {
    performanceScore: 0.9,
    fcpMs: 30,
    lcpMs: 600,
    speedIndexMs: 700,
    interactiveMs: 800,
    totalBlockingTimeMs: 10,
    cls: 0,
    protocols: ['h2'],
    navProtocol: 'h2',
    queryProtocols: ['h2'],
    queryRequestCount: 6,
    network: { totalRequests: 20, totalBytes: 50_000 },
    ...over,
  };
}

function okRun(lcpMs: number): BenchRun {
  return {
    metrics: metrics({ lcpMs }),
    ch: {
      dashboard: { queryCount: 7, execMsSum: 300, readRowsSum: 1000 },
      other: { queryCount: 2, execMsSum: 5, readRowsSum: 0 },
    },
    cacheCleared: true,
    startedAtMs: 0,
    finishedAtMs: 1,
  };
}

describe('summarizeCell', () => {
  it('medians the ok runs and excludes errored ones', () => {
    const errored: BenchRun = { ...okRun(600), error: 'nav failed' };
    const summary = summarizeCell(TARGET, [okRun(600), okRun(800), errored]);
    expect(summary.runs).toBe(3);
    expect(summary.errored).toBe(1);
    expect(summary.cacheClearedRuns).toBe(3);
    expect(summary.lcp?.median).toBe(800);
    expect(summary.chDashboard?.execMsSum).toBe(300);
    expect(summary.chOther?.execMsSum).toBe(5);
    expect(summary.queryRequestCount).toBe(6);
    expect(summary.totalRequests).toBe(20);
  });

  it('proves h2 only when the document AND the query requests resolved over h2', () => {
    expect(summarizeCell(TARGET, [okRun(600)]).allH2).toBe(true);
    const navH1: BenchRun = { ...okRun(600), metrics: metrics({ navProtocol: 'http/1.1' }) };
    expect(summarizeCell(TARGET, [navH1]).allH2).toBe(false);
    // A document over h2 whose ClickHouse queries downgraded to h1 must NOT pass.
    const queryH1: BenchRun = { ...okRun(600), metrics: metrics({ queryProtocols: ['http/1.1'] }) };
    expect(summarizeCell(TARGET, [queryH1]).allH2).toBe(false);
  });
});
