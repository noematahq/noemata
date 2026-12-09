import { describe, expect, test } from 'vitest';
import { detectChanges, type DetectedChange } from './detect_changes.ts';

/** Deterministic PRNG (mulberry32) so the synthetic noise is stable across runs. */
function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Approximately N(0,1) via the central limit of 12 uniforms. */
function gaussian(random: () => number): () => number {
  return () => {
    let sum = 0;
    for (let i = 0; i < 12; i += 1) {
      sum += random();
    }
    return sum - 6;
  };
}

const indices = (n: number) => Array.from({ length: n }, (_, i) => i);

function summarize(changes: DetectedChange[]) {
  return changes.map(({ index, kind, direction }) => ({ index, kind, direction }));
}

describe('detectChanges', () => {
  test('finds nothing in a constant series', () => {
    const y = new Array(50).fill(7);
    expect(detectChanges(indices(50), y)).toEqual([]);
  });

  test('finds nothing in stationary noise', () => {
    const noise = gaussian(rng(7));
    const y = Array.from({ length: 120 }, () => noise());
    expect(detectChanges(indices(120), y)).toEqual([]);
  });

  test('finds nothing in stationary sparse counts', () => {
    // The canonical low-traffic error-count series: mostly zeros with
    // recurring ones. The local MAD collapses on such data, and each
    // nonzero point once read as an infinitely significant spike.
    const random = rng(14);
    const y = Array.from({ length: 400 }, () => (random() < 0.08 ? 1 : 0));
    expect(detectChanges(indices(400), y)).toEqual([]);
  });

  test('finds nothing in stationary quantized noise', () => {
    const noise = gaussian(rng(15));
    const y = Array.from({ length: 300 }, () => Math.round(noise() * 2));
    expect(detectChanges(indices(300), y)).toEqual([]);
  });

  test('finds a step in a sparse count series instead of masking it away', () => {
    const random = rng(16);
    const y = Array.from({ length: 400 }, (_, i) => (random() < (i < 200 ? 0.05 : 0.6) ? 1 : 0));
    const changes = detectChanges(indices(400), y, { kinds: ['step'] });
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((change) => change.kind === 'step')).toBe(true);
    expect(changes.some((change) => Math.abs(change.index - 200) <= 15)).toBe(true);
  });

  test('finds an upward step change', () => {
    const noise = gaussian(rng(1));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 8) + noise() * 0.5);
    const changes = detectChanges(indices(100), y);
    expect(summarize(changes)).toEqual([{ index: 50, kind: 'step', direction: 'up' }]);
    // Half at 0 and half at 8 has a standard deviation of ~4, so the
    // step spans two of them: past the warning band, short of critical.
    expect(changes[0].severity).toBe('warning');
    expect(changes[0].provisional).toBe(false);
    expect(changes[0].valueBefore).toBeCloseTo(0, 0);
    expect(changes[0].valueAfter).toBeCloseTo(8, 0);
  });

  test('finds a downward step change', () => {
    const noise = gaussian(rng(2));
    const y = Array.from({ length: 100 }, (_, i) => (i < 40 ? 10 : 4) + noise() * 0.5);
    const changes = detectChanges(indices(100), y);
    expect(summarize(changes)).toEqual([{ index: 40, kind: 'step', direction: 'down' }]);
  });

  test('finds a trend change at the knee of a ramp', () => {
    const noise = gaussian(rng(3));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : (i - 50) * 0.4) + noise() * 0.5);
    const changes = detectChanges(indices(100), y);
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('trend');
    expect(changes[0].direction).toBe('up');
    expect(Math.abs(changes[0].index - 50)).toBeLessThanOrEqual(3);
  });

  test('finds a spike and reports the excursion against the local baseline', () => {
    const noise = gaussian(rng(4));
    const y = Array.from({ length: 80 }, () => 5 + noise() * 0.5);
    y[37] = 25;
    const changes = detectChanges(indices(80), y);
    expect(summarize(changes)).toEqual([{ index: 37, kind: 'spike', direction: 'up' }]);
    expect(changes[0].valueBefore).toBeCloseTo(5, 0);
    expect(changes[0].valueAfter).toBeCloseTo(25, 5);
  });

  test('finds a dip', () => {
    const noise = gaussian(rng(5));
    const y = Array.from({ length: 80 }, () => 5 + noise() * 0.5);
    y[61] = -15;
    const changes = detectChanges(indices(80), y);
    expect(summarize(changes)).toEqual([{ index: 61, kind: 'dip', direction: 'down' }]);
  });

  test('does not report the edges of a step as spikes', () => {
    const noise = gaussian(rng(6));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 10) + noise() * 0.3);
    const changes = detectChanges(indices(100), y);
    expect(changes.every((change) => change.kind === 'step')).toBe(true);
  });

  test('reports a short new regime at the window edge as a step, not a dip', () => {
    // The freshest change: a step whose new level holds only the last
    // few points. The one-sided spike test once labelled it a dip (a
    // transient that "returned", which is false) and its masking hid
    // the step from the segmentation.
    for (let seed = 30; seed < 40; seed += 1) {
      const noise = gaussian(rng(seed));
      const y = Array.from({ length: 60 }, (_, i) => (i < 55 ? 5 : 0) + noise() * 0.3);
      const changes = detectChanges(indices(60), y);
      expect(
        changes.filter(
          (change) => change.index >= 50 && (change.kind === 'spike' || change.kind === 'dip'),
        ),
      ).toEqual([]);
      const step = changes.find((change) => change.kind === 'step' && change.index === 55);
      expect(step).toBeDefined();
      // Five points of evidence follow the boundary — the minimum the
      // segmentation can open — so the report is marked provisional.
      expect(step?.provisional).toBe(true);
    }
  });

  test('finds a variance change as a distribution change', () => {
    const noise = gaussian(rng(8));
    const y = Array.from({ length: 120 }, (_, i) => noise() * (i < 60 ? 0.5 : 4));
    const changes = detectChanges(indices(120), y);
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('distribution');
    expect(changes[0].direction).toBe('up');
    expect(Math.abs(changes[0].index - 60)).toBeLessThanOrEqual(4);
  });

  test('finds multiple changes of different kinds in one series', () => {
    const noise = gaussian(rng(9));
    const y = Array.from({ length: 160 }, (_, i) => {
      const base = i < 60 ? 0 : 6;
      const ramp = i >= 120 ? (i - 120) * 0.5 : 0;
      return base + ramp + noise() * 0.5;
    });
    y[30] = 20;
    const changes = detectChanges(indices(160), y);
    expect(changes.map(({ kind, direction }) => ({ kind, direction }))).toEqual([
      { kind: 'spike', direction: 'up' },
      { kind: 'step', direction: 'up' },
      { kind: 'trend', direction: 'up' },
    ]);
    expect(changes[0].index).toBe(30);
    expect(changes[1].index).toBe(60);
    // The first ramp point equals the pre-ramp level, so the knee is
    // ambiguous by a point.
    expect(Math.abs(changes[2].index - 120)).toBeLessThanOrEqual(2);
  });

  test('an empty types array finds nothing', () => {
    const noise = gaussian(rng(17));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 8) + noise() * 0.5);
    y[20] = 30;
    expect(detectChanges(indices(100), y, { kinds: [] })).toEqual([]);
  });

  test('floors a fractional maxChanges instead of throwing', () => {
    const noise = gaussian(rng(19));
    const y = Array.from(
      { length: 150 },
      (_, i) => (i < 50 ? 0 : i < 100 ? 8 : 20) + noise() * 0.5,
    );
    expect(detectChanges(indices(150), y, { maxChanges: 1.5 }).length).toBeLessThanOrEqual(1);
  });

  test('types restricts what is looked for', () => {
    const noise = gaussian(rng(10));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 8) + noise() * 0.5);
    y[20] = 30;
    const spikesOnly = detectChanges(indices(100), y, { kinds: ['spike', 'dip'] });
    expect(summarize(spikesOnly)).toEqual([{ index: 20, kind: 'spike', direction: 'up' }]);
    const stepsOnly = detectChanges(indices(100), y, { kinds: ['step'] });
    expect(stepsOnly.every((change) => change.kind === 'step')).toBe(true);
    expect(stepsOnly.length).toBeGreaterThan(0);
  });

  test('maxChanges keeps the largest changes', () => {
    const noise = gaussian(rng(11));
    const y = Array.from({ length: 150 }, (_, i) => {
      if (i < 50) {
        return 0;
      }
      if (i < 100) {
        return 1.2;
      }
      return 30;
    }).map((value) => value + noise() * 0.5);
    const all = detectChanges(indices(150), y, { minMagnitude: 0 });
    expect(all.length).toBeGreaterThanOrEqual(2);
    const capped = detectChanges(indices(150), y, { maxChanges: 1, minMagnitude: 0 });
    expect(capped).toHaveLength(1);
    expect(capped[0].index).toBe(100);
    expect(capped[0].magnitude).toBe(Math.max(...all.map((change) => change.magnitude)));
  });

  test('is invariant to the scale of x and to affine transforms of y', () => {
    const noise = gaussian(rng(13));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 8) + noise() * 0.5);
    const epochMs = indices(100).map((i) => 1_700_000_000_000 + i * 60_000);
    const scaledY = y.map((value) => value * 1e9 + 1e12);

    const baseline = summarize(detectChanges(indices(100), y));
    expect(summarize(detectChanges(epochMs, y))).toEqual(baseline);
    expect(summarize(detectChanges(indices(100), scaledY))).toEqual(baseline);
  });

  test('magnitude measures a step in the series own standard deviations', () => {
    const noise = gaussian(rng(21));
    // Half at 0 and half at 8 has a standard deviation of 4, so the step
    // spans two of them whatever the units.
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 8) + noise() * 0.2);
    const [change] = detectChanges(indices(100), y);
    expect(change.magnitude).toBeCloseTo(2, 1);

    const scaled = y.map((value) => value * 1e6 + 7e9);
    expect(detectChanges(indices(100), scaled)[0].magnitude).toBeCloseTo(2, 1);
  });

  test('magnitude of a trend change is the displacement its slope accumulates', () => {
    const noise = gaussian(rng(22));
    // Flat, then a ramp that climbs 10 over the second half.
    const y = Array.from(
      { length: 120 },
      (_, i) => (i < 60 ? 0 : ((i - 60) / 60) * 10) + noise() * 0.05,
    );
    const [change] = detectChanges(indices(120), y, { kinds: ['trend'] });
    expect(change.kind).toBe('trend');
    // The level is continuous at the boundary, so a level difference would
    // report nothing; the slope displacement is what makes this visible.
    expect(Math.abs(change.valueAfter - change.valueBefore)).toBeLessThan(0.5);
    expect(change.magnitude).toBeGreaterThan(1);
  });

  test('minMagnitude drops changes too small to matter, however significant', () => {
    const noise = gaussian(rng(23));
    // A near-noiseless counter with a step far below its own spread: the
    // evidence is overwhelming, the change is not worth reporting.
    const y = Array.from({ length: 120 }, (_, i) => i * 0.5 + (i < 60 ? 0 : 0.4) + noise() * 0.01);
    const all = detectChanges(indices(120), y, { minMagnitude: 0 });
    expect(all.length).toBeGreaterThan(0);
    expect(Math.max(...all.map((change) => change.magnitude))).toBeLessThan(0.2);
    expect(detectChanges(indices(120), y)).toEqual([]);
  });

  test('minMagnitude is applied before maxChanges ranks what is left', () => {
    const noise = gaussian(rng(24));
    const y = Array.from({ length: 150 }, (_, i) => {
      if (i < 50) {
        return 0;
      }
      return i < 100 ? 0.3 : 30;
    }).map((value) => value + noise() * 0.05);
    // The small step is the more significant of the two, so a cap applied
    // first would keep it and drop the one that matters.
    const capped = detectChanges(indices(150), y, { maxChanges: 1 });
    expect(capped).toHaveLength(1);
    expect(capped[0].index).toBe(100);
  });

  test('severity bands magnitude at the noise scale and at three of it', () => {
    const noise = gaussian(rng(25));
    // A spike towering over tight noise: many standard deviations.
    const spiky = Array.from({ length: 80 }, () => 5 + noise() * 0.5);
    spiky[40] = 40;
    expect(detectChanges(indices(80), spiky)[0].severity).toBe('critical');

    // A jump on a near-noiseless ramp, small next to the ramp's own
    // spread: overwhelmingly significant, but only ~0.3 magnitude.
    const modest = Array.from(
      { length: 120 },
      (_, i) => i * 0.1 + (i < 60 ? 0 : 1) + noise() * 0.02,
    );
    const found = detectChanges(indices(120), modest, { kinds: ['step'] });
    expect(found.length).toBeGreaterThan(0);
    for (const change of found) {
      expect(change.severity).toBe('info');
    }
  });

  test('a change is provisional only while a window edge truncates its evidence', () => {
    const noise = gaussian(rng(26));
    const y = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 8) + noise() * 0.5);
    y[96] = 30;
    const changes = detectChanges(indices(100), y);
    const step = changes.find((change) => change.kind === 'step');
    const spike = changes.find((change) => change.kind === 'spike');
    expect(step?.provisional).toBe(false);
    expect(spike?.provisional).toBe(true);
  });

  test('removes a clean cycle by default and reports it under seasonality none', () => {
    // Eight square-wave cycles: the shape that once produced two changes
    // per cycle edge on a labelled anomaly-free benchmark series.
    const noise = gaussian(rng(27));
    const y = Array.from({ length: 160 }, (_, i) => (i % 20 < 10 ? 0 : 10) + noise() * 0.2);
    expect(detectChanges(indices(160), y)).toEqual([]);
    expect(detectChanges(indices(160), y, { seasonality: 'none' }).length).toBeGreaterThan(2);
  });

  test('a numeric seasonality is a period in points', () => {
    const noise = gaussian(rng(28));
    const y = Array.from({ length: 160 }, (_, i) => (i % 20 < 10 ? 0 : 10) + noise() * 0.2);
    expect(detectChanges(indices(160), y, { seasonality: 20 })).toEqual([]);
  });

  test('a smoothly accelerating series collapses to one non_stationary verdict', () => {
    const noise = gaussian(rng(31));
    // Quadratic growth: the slope increases everywhere, so a piecewise
    // linear fit can only express it as a same-direction trend staircase.
    const y = Array.from({ length: 150 }, (_, i) => (i / 30) ** 2 + noise() * 0.02);
    const changes = detectChanges(indices(150), y);
    expect(changes).toHaveLength(1);
    const [verdict] = changes;
    expect(verdict.kind).toBe('non_stationary');
    expect(verdict.index).toBe(0);
    expect(verdict.direction).toBe('up');
    expect(verdict.provisional).toBe(false);
    expect(verdict.magnitude).toBeGreaterThan(0.2);
    // The levels are the fitted ends of the drift.
    expect(verdict.valueBefore).toBeCloseTo(0, 0);
    expect(verdict.valueAfter).toBeCloseTo(25, 0);

    // Without the verdict on the menu, the staircase reports as
    // authored — each step is individually small, so the size floor
    // comes off to see it.
    const staircase = detectChanges(indices(150), y, {
      kinds: ['step', 'trend', 'distribution'],
      minMagnitude: 0,
    });
    expect(staircase.length).toBeGreaterThanOrEqual(2);
    expect(staircase.every((change) => change.kind === 'trend')).toBe(true);

    // Alone on the menu, the verdict still reports.
    const alone = detectChanges(indices(150), y, { kinds: ['non_stationary'] });
    expect(alone.map((change) => change.kind)).toEqual(['non_stationary']);
  });

  test('a staircase that bends both ways keeps its trend changes', () => {
    const noise = gaussian(rng(32));
    // Flat, then rising, then flat: the slope goes up and then back
    // down — two regime changes, not one drift.
    const y = Array.from({ length: 180 }, (_, i) => {
      const base = i < 60 ? 0 : i < 120 ? (i - 60) * 0.4 : 24;
      return base + noise() * 0.3;
    });
    const changes = detectChanges(indices(180), y);
    expect(changes.filter((change) => change.kind === 'trend').length).toBeGreaterThanOrEqual(2);
    expect(changes.some((change) => change.kind === 'non_stationary')).toBe(false);
  });

  test('a step survives seasonal adjustment', () => {
    const noise = gaussian(rng(29));
    const y = Array.from({ length: 160 }, (_, i) => {
      const cycle = i % 20 < 10 ? 0 : 10;
      return cycle + (i >= 100 ? 15 : 0) + noise() * 0.2;
    });
    const changes = detectChanges(indices(160), y);
    expect(
      changes.some((change) => change.kind === 'step' && Math.abs(change.index - 100) <= 2),
    ).toBe(true);
  });

  test('reads typed arrays the same as plain arrays', () => {
    const noise = gaussian(rng(21));
    const y = Array.from({ length: 300 }, (_, i) => {
      const level = i >= 180 ? 6 : 0;
      const spike = i === 90 ? 12 : 0;
      return level + spike + noise();
    });
    const x = indices(300).map((i) => 1_700_000_000_000 + i * 60_000);
    const typed = detectChanges(Float64Array.from(x), Float64Array.from(y));

    expect(summarize(typed)).toEqual([
      { index: 90, kind: 'spike', direction: 'up' },
      { index: 180, kind: 'step', direction: 'up' },
    ]);
    expect(typed).toEqual(detectChanges(x, y));
  });
});
