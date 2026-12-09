import { describe, expect, test } from 'vitest';
import * as Plot from '@observablehq/plot';
import { axisOccupies, plotAxisSides } from './axis_margins.ts';

/**
 * `axisOccupies` mirrors a default that lives inside Observable Plot rather
 * than in its public API (`plot.js`: `fxAxis = xAxis === 'top' || xAxis === null
 * ? 'bottom' : 'top'`, and the same shape for `fy`). These cases pin the
 * mirrored rule, so a Plot upgrade that changes it fails here instead of
 * silently clipping facet labels.
 */
describe('axisOccupies', () => {
  test('no facet scale means no side to reserve', () => {
    expect(axisOccupies(undefined, 'bottom', 'bottom')).toBe(false);
  });

  test('a hidden facet axis reserves nothing', () => {
    expect(axisOccupies({ axis: false }, 'bottom', 'bottom')).toBe(false);
  });

  test('falls back to the side Plot would pick', () => {
    // Inner x axis shown → Plot puts fx opposite it, on top.
    expect(axisOccupies({}, 'bottom', 'top')).toBe(false);
    expect(axisOccupies({}, 'top', 'top')).toBe(true);
    // Inner x axis hidden (the grouped-bar case) → fx takes the bottom.
    expect(axisOccupies({}, 'bottom', 'bottom')).toBe(true);
  });

  test('an authored anchor wins over the fallback', () => {
    expect(axisOccupies({ axis: 'bottom' }, 'bottom', 'top')).toBe(true);
    expect(axisOccupies({ axis: 'top' }, 'bottom', 'bottom')).toBe(false);
  });

  test('`both` claims either side, as it does on a data axis', () => {
    expect(axisOccupies({ axis: 'both' }, 'left', 'right')).toBe(true);
    expect(axisOccupies({ axis: 'both' }, 'right', 'right')).toBe(true);
  });
});

/**
 * Why `PlotComponent` refuses the crosshair on a faceted chart: the overlay
 * projects through the one x scale `plot.scale('x')` hands back, and under
 * faceting that scale's range covers a single facet, not the frame. Projecting
 * a full-width pointer through it would misplace the cursor and make a brush
 * commit the wrong time range. A bar over time is what reaches this — it lowers
 * to an invertible `rectY` on a utc scale.
 */
describe('faceted x scale range', () => {
  const data = [
    { t: new Date('2024-01-01'), v: 5, region: 'a' },
    { t: new Date('2024-01-05'), v: 7, region: 'a' },
    { t: new Date('2024-01-01'), v: 3, region: 'b' },
    { t: new Date('2024-01-05'), v: 9, region: 'b' },
  ];
  /** The bucket width `rewriteOverTimeMark` stamps on the retagged mark. */
  const DAY_MS = 86_400_000;

  test('spans one facet, while the unfaceted scale spans the frame', () => {
    const width = 1000;
    const plain = Plot.plot({
      width,
      marks: [Plot.rectY(data, { x: 't', y: 'v', interval: DAY_MS })],
    });
    const faceted = Plot.plot({
      width,
      marks: [Plot.rectY(data, { x: 't', y: 'v', fx: 'region', interval: DAY_MS })],
    });
    const span = (plot: ReturnType<typeof Plot.plot>): number => {
      const [start, end] = plot.scale('x')!.range as [number, number];
      return end - start;
    };
    // Two facets, so the faceted scale covers well under half the frame — the
    // overlay would place a cursor at roughly double its true offset.
    expect(span(faceted)).toBeLessThan(span(plain) / 2);
  });

  test('stays invertible when faceted, so invertibility alone cannot gate the overlay', () => {
    const faceted = Plot.plot({
      width: 1000,
      marks: [Plot.rectY(data, { x: 't', y: 'v', fx: 'region', interval: DAY_MS })],
    });
    expect(faceted.scale('x')!.invert).toBeTypeOf('function');
  });
});

describe('plotAxisSides', () => {
  test('a facet axis lands opposite its data axis', () => {
    expect(plotAxisSides({ x: {}, y: {}, fx: {}, fy: {} })).toEqual({
      yOnLeft: true,
      yOnRight: false,
      xAtTop: false,
      xAtBottom: true,
      fxAtTop: true,
      fxAtBottom: false,
      fyOnLeft: false,
      fyOnRight: true,
    });
  });

  test('a facet axis takes the side of a hidden data axis', () => {
    expect(plotAxisSides({ x: { axis: false }, y: { axis: false }, fx: {}, fy: {} })).toMatchObject(
      {
        fxAtBottom: true,
        fyOnLeft: true,
      },
    );
  });
});
