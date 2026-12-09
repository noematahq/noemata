import { describe, expect, test } from 'vitest';
import { applySchemeOverride, schemeInterpolator } from './chart_scheme_overrides.ts';

/** The colour each mode's surface takes behind a chart cell. */
const PANEL_DARK = [17, 17, 17];
const BG_MUTED_LIGHT = [244, 244, 245];

function parseRgb(color: string): number[] {
  const parts = color.match(/[\d.]+/g);
  if (parts === null) {
    throw new Error(`not an rgb() colour: ${color}`);
  }
  return parts.slice(0, 3).map(Number);
}

/** WCAG relative luminance. */
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((channel) => {
    const v = channel / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number[], b: number[]): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** The lowest of `n` evenly spaced samples — the colour the quietest bucket takes. */
function lowestBucket(interpolate: (t: number) => string): number[] {
  return parseRgb(interpolate(0));
}

describe('schemeInterpolator', () => {
  test('light mode leaves a continuous scale to d3', () => {
    expect(schemeInterpolator('blues', 'light')).toBeUndefined();
    expect(schemeInterpolator('blues', 'light', 'linear')).toBeUndefined();
  });

  test('dark mode overrides whatever the scale type', () => {
    expect(schemeInterpolator('blues', 'dark')).toBeTypeOf('function');
    expect(schemeInterpolator('blues', 'dark', 'linear')).toBeTypeOf('function');
    expect(schemeInterpolator('blues', 'dark', 'quantile')).toBeTypeOf('function');
  });

  test('a bucketed scale overrides in light mode too', () => {
    for (const type of ['quantile', 'quantize', 'threshold']) {
      expect(schemeInterpolator('blues', 'light', type)).toBeTypeOf('function');
    }
  });

  test('a scheme with no ramp of ours is left for Plot to resolve', () => {
    expect(schemeInterpolator('viridis', 'light', 'quantile')).toBeUndefined();
    expect(schemeInterpolator('viridis', 'dark', 'quantile')).toBeUndefined();
  });

  // The reason the bucketed floor exists: the lowest bucket holds data, so it
  // must not take the colour of a cell that holds none.
  test('the bucketed floor separates the quietest bucket from the surface', () => {
    const darkContinuous = schemeInterpolator('blues', 'dark');
    const darkBucketed = schemeInterpolator('blues', 'dark', 'quantile');
    expect(contrast(lowestBucket(darkContinuous!), PANEL_DARK)).toBeCloseTo(1, 1);
    expect(contrast(lowestBucket(darkBucketed!), PANEL_DARK)).toBeGreaterThan(1.5);

    const lightBucketed = schemeInterpolator('blues', 'light', 'quantile');
    expect(contrast(lowestBucket(lightBucketed!), BG_MUTED_LIGHT)).toBeGreaterThan(1.4);
  });

  test('every ramp is defined in both modes', () => {
    for (const scheme of ['blues', 'oranges', 'reds', 'greens']) {
      expect(schemeInterpolator(scheme, 'dark'), scheme).toBeTypeOf('function');
      expect(schemeInterpolator(scheme, 'light', 'quantile'), scheme).toBeTypeOf('function');
    }
  });
});

describe('applySchemeOverride', () => {
  test('swaps a recognized scheme for an interpolator', () => {
    const options: Record<string, unknown> = { scheme: 'blues', type: 'quantile' };
    applySchemeOverride(options, 'light');
    expect(options.scheme).toBeUndefined();
    expect(options.interpolate).toBeTypeOf('function');
  });

  test('leaves an unrecognized scheme in place', () => {
    const options: Record<string, unknown> = { scheme: 'viridis', type: 'quantile' };
    applySchemeOverride(options, 'light');
    expect(options).toEqual({ scheme: 'viridis', type: 'quantile' });
  });

  test('leaves a light continuous scale in place', () => {
    const options: Record<string, unknown> = { scheme: 'blues' };
    applySchemeOverride(options, 'light');
    expect(options).toEqual({ scheme: 'blues' });
  });
});
