import { PerformanceObserver } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import type { RollupWindow, RouteCandidate } from './rollup_eligibility.ts';
import { RollupRouteBounds } from './rollup_eligibility.ts';
import {
  chooseRollupRoute,
  RAW_ROUTE,
  RollupDecision,
  rollupRouteKey,
  type RollupRoute,
  type SkippedCandidate,
} from './rollup_route.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 0, 1);
const WINDOW: RollupWindow = { start: START, end: START + HOUR };
const NOW = START + 24 * HOUR;

/** An installed variant of `grainMs` named by its grain, ready and covering a day around `START`. */
function variant(grainMs: number, overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  const name = `noemata_rollup_spans_${grainMs / MINUTE}m`;
  return {
    table: `${name}__01234567`,
    name,
    grainMs,
    ready: true,
    retired: false,
    covered: { fromMs: START - 24 * HOUR, toMs: START + 24 * HOUR },
    retentionMs: null,
    ...overrides,
  };
}

interface Case {
  candidates: readonly RouteCandidate[];
  window?: RollupWindow | null;
  interval?: TimeInterval | null;
  nowMs?: number;
}

/** The route and the refusals of a decision, with each refusal as `code: reason`. */
function decide({ candidates, window = WINDOW, interval = null, nowMs = NOW }: Case): {
  route: RollupRoute;
  skipped: string[];
} {
  const decision = RollupDecision.decide(candidates, window, interval, nowMs);
  return {
    route: decision.route,
    skipped: decision
      .skipped()
      .map(({ index, code, reason }: SkippedCandidate) => `${index} ${code}: ${reason}`),
  };
}

function routed(
  index: number,
  edges: 'none' | 'start' | 'end' | 'both',
  window: RollupWindow,
  covered: RollupWindow,
): RollupRoute {
  return { rollup: { index, edges, window, covered } };
}

describe('RollupDecision', () => {
  it('reads a window of whole buckets that the variant holds', () => {
    expect(
      decide({ candidates: [variant(MINUTE)], interval: { value: 5, unit: 'minutes' } }),
    ).toEqual({ route: routed(0, 'none', WINDOW, WINDOW), skipped: [] });
  });

  it('reads raw rows for each end of the window that falls inside a bucket', () => {
    const shapes = {
      start: { start: START + 30_000, end: START + 10 * MINUTE },
      end: { start: START, end: START + 10 * MINUTE + 15_000 },
      both: { start: START + 30_000, end: START + 10 * MINUTE + 15_000 },
    };
    expect(
      Object.fromEntries(
        Object.entries(shapes).map(([label, window]) => [
          label,
          decide({ candidates: [variant(MINUTE)], window }).route,
        ]),
      ),
    ).toEqual({
      start: routed(0, 'start', shapes.start, { start: START + MINUTE, end: START + 10 * MINUTE }),
      end: routed(0, 'end', shapes.end, { start: START, end: START + 10 * MINUTE }),
      both: routed(0, 'both', shapes.both, { start: START + MINUTE, end: START + 10 * MINUTE }),
    });
  });

  it('names why each variant does not hold the buckets a level reads, with the code of the reason', () => {
    const refusal = (input: Omit<Case, 'candidates'>, overrides: Partial<RouteCandidate> = {}) =>
      decide({ ...input, candidates: [variant(MINUTE, overrides)] }).skipped;
    const target = variant(MINUTE).table;
    expect({
      notReady: refusal({}, { ready: false }),
      retired: refusal({}, { retired: true }),
      unfilled: refusal({}, { covered: null }),
      // The materialized view keeps the covered range open above.
      uncovered: refusal(
        {},
        { covered: { fromMs: START + 30 * MINUTE, toMs: Number.POSITIVE_INFINITY } },
      ),
      narrow: refusal({ window: { start: START + 1_000, end: START + 50_000 } }),
      unbounded: refusal({ window: null }),
      grain: decide({
        candidates: [variant(2 * HOUR)],
        window: { start: START, end: START + 24 * HOUR },
        interval: { value: 5, unit: 'hours' },
      }).skipped,
    }).toEqual({
      notReady: [`0 not_ready: rollup ${target} is not ready`],
      retired: [`0 retired: rollup ${target} is retired`],
      unfilled: [`0 not_covered: rollup ${target} holds no rows yet`],
      uncovered: [
        `0 not_covered: rollup ${target} holds 2026-01-01T00:30:00Z on, ` +
          'which does not include the window 2026-01-01T00:00:00Z to 2026-01-01T01:00:00Z',
      ],
      narrow: [
        '0 window_edges: the window 2026-01-01T00:00:01Z to 2026-01-01T00:00:50Z holds no whole 1 minute bucket',
      ],
      unbounded: [`0 no_window: rollup ${target} has a bounded range, but the level has no window`],
      grain: ['0 grain: grain 2 hours does not divide the 5 hours bucket'],
    });
  });

  it("starts the variant's range at the oldest bucket its retention keeps at the time of the read", () => {
    const expired = variant(MINUTE, { retentionMs: 12 * HOUR });
    const kept = variant(MINUTE, { retentionMs: 48 * HOUR });
    const droppedAtMs = START + 48 * HOUR;
    expect({
      expired: decide({ candidates: [expired] }).skipped,
      kept: 'rollup' in decide({ candidates: [kept] }).route,
      before: 'rollup' in decide({ candidates: [kept], nowMs: droppedAtMs - 1 }).route,
      at: 'rollup' in decide({ candidates: [kept], nowMs: droppedAtMs }).route,
    }).toEqual({
      expired: [
        `0 not_covered: rollup ${expired.table} holds 2026-01-01T12:01:00Z to ` +
          '2026-01-02T00:00:00Z, which does not include the window 2026-01-01T00:00:00Z to ' +
          '2026-01-01T01:00:00Z',
      ],
      kept: true,
      before: true,
      at: false,
    });
  });

  it('reads the coarsest variant that answers, and names the finer one as displaced', () => {
    expect(decide({ candidates: [variant(MINUTE), variant(5 * MINUTE)] })).toEqual({
      route: routed(1, 'none', WINDOW, WINDOW),
      skipped: [
        '0 coarser: rollup noemata_rollup_spans_5m answers the level at a grain of 5 minutes',
      ],
    });
  });

  it('keeps an aligned finer variant over a coarser one with raw edges', () => {
    const window = { start: START + MINUTE, end: START + HOUR };
    expect(decide({ candidates: [variant(5 * MINUTE), variant(MINUTE)], window })).toEqual({
      route: routed(1, 'none', window, window),
      skipped: [
        '0 raw_edges: the window 2026-01-01T00:01:00Z to 2026-01-01T01:00:00Z does not align to ' +
          'whole 5 minutes buckets: the first 4m of it falls inside a bucket; ' +
          'rollup noemata_rollup_spans_1m answers without raw edges',
      ],
    });
  });

  it('reads the coarsest variant with raw edges when no variant answers without them', () => {
    const window = { start: START + 30_000, end: START + HOUR + 15_000 };
    expect(decide({ candidates: [variant(MINUTE), variant(5 * MINUTE)], window })).toEqual({
      route: routed(1, 'both', window, { start: START + 5 * MINUTE, end: START + HOUR }),
      skipped: [
        '0 coarser: rollup noemata_rollup_spans_5m answers the level at a grain of 5 minutes',
      ],
    });
  });

  it('reads the declared table when no variant is eligible', () => {
    expect(decide({ candidates: [variant(MINUTE, { ready: false })] }).route).toEqual({ raw: {} });
  });
});

describe('chooseRollupRoute', () => {
  it('keys the route of an earlier decision while the variant and edge shape stay', () => {
    const candidates = [variant(MINUTE), variant(5 * MINUTE)];
    const bounds = new RollupRouteBounds();
    const later = { start: START + 10 * MINUTE + 30_000, end: START + 2 * HOUR };
    const key = (window: RollupWindow) => chooseRollupRoute(candidates, window, null, NOW, bounds);
    expect({
      first: key({ start: START + 30_000, end: START + HOUR }),
      later: key(later),
      bounds: { ...bounds },
      aligned: key(WINDOW),
      unready: chooseRollupRoute([variant(MINUTE, { ready: false })], WINDOW, null, NOW, bounds),
    }).toEqual({
      first: rollupRouteKey(1, 'start'),
      later: rollupRouteKey(1, 'start'),
      bounds: {
        windowStart: later.start,
        windowEnd: later.end,
        coveredStart: START + 15 * MINUTE,
        coveredEnd: later.end,
      },
      aligned: rollupRouteKey(1, 'none'),
      unready: RAW_ROUTE,
    });
  });

  it('allocates nothing on a repeated check', async () => {
    const candidates = [
      variant(MINUTE),
      variant(5 * MINUTE),
      variant(HOUR, { covered: { fromMs: START, toMs: START + HOUR } }),
    ];
    const interval: TimeInterval = { value: 5, unit: 'minutes' };
    const bounds = new RollupRouteBounds();
    // Windows that slide by 1 s, built outside the measured loop, start and end inside a 5 m bucket.
    const windows = Array.from({ length: 64 }, (_, i) => ({
      start: START + 30_000 + i * 1000,
      end: START + HOUR + 15_000 + i * 1000,
    }));
    const expected = rollupRouteKey(1, 'both');
    const run = (count: number): number => {
      let mismatches = 0;
      for (let i = 0; i < count; i++) {
        if (chooseRollupRoute(candidates, windows[i & 63]!, interval, NOW, bounds) !== expected) {
          mismatches++;
        }
      }
      return mismatches;
    };
    run(200_000);
    const calls = 1_000_000;
    await setImmediate();
    let collections = 0;
    const observer = new PerformanceObserver((list) => {
      collections += list.getEntries().length;
    });
    observer.observe({ entryTypes: ['gc'] });
    const before = getHeapStatistics().used_heap_size;
    const started = performance.now();
    const mismatches = run(calls);
    const elapsed = performance.now() - started;
    const allocated = getHeapStatistics().used_heap_size - before;
    await setImmediate();
    observer.disconnect();
    // One allocated byte per call would grow the heap by about 1 MB; 16 bytes would also start a collection.
    expect({ mismatches, collections, allocatedUnder64KB: allocated < 65_536 }).toEqual({
      mismatches: 0,
      collections: 0,
      allocatedUnder64KB: true,
    });
    expect(elapsed / calls).toBeLessThan(0.002);
  });
});
