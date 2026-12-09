import { describe, expect, test } from 'vitest';
import type {
  WaterfallEvent,
  WaterfallEventColor,
} from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { buildWaterfallColors } from './waterfall_color.ts';

/** A span carrying just enough to resolve a colour. */
function span(id: string, color?: WaterfallEventColor): WaterfallEvent {
  return {
    id,
    parentId: null,
    start: 0,
    end: 10,
    duration: 10,
    header: { label: id, ...(color !== undefined && { color }) },
  };
}

const NEUTRAL = 'fg.muted';

describe('buildWaterfallColors', () => {
  describe('spans', () => {
    test('no channel leaves every span on the neutral fill, with no legend', () => {
      const colors = buildWaterfallColors({
        events: [span('a'), span('b')],
        channel: undefined,
        colorMode: 'light',
      });

      expect(colors.span(undefined)).toEqual({ fill: NEUTRAL, ink: 'bg' });
      expect(colors.legend).toEqual([]);
    });

    test('a categorical channel gives each distinct reading its own colour', () => {
      const events = [
        span('a', { value: 'frontend' }),
        span('b', { value: 'checkout' }),
        span('c', { value: 'frontend' }),
      ];
      const colors = buildWaterfallColors({
        events,
        channel: { kind: 'categorical' },
        colorMode: 'light',
      });

      const frontend = colors.span({ value: 'frontend' }).fill;
      const checkout = colors.span({ value: 'checkout' }).fill;
      expect(frontend).not.toBe(checkout);
      // The same reading is the same colour wherever it appears.
      expect(colors.span({ value: 'frontend' }).fill).toBe(frontend);
      expect(colors.legend).toEqual([
        { label: 'frontend', text: 'frontend', color: frontend },
        { label: 'checkout', text: 'checkout', color: checkout },
      ]);
    });

    test('a reading the data never carries falls back to the neutral fill', () => {
      const colors = buildWaterfallColors({
        events: [span('a', { value: 'frontend' })],
        channel: { kind: 'categorical' },
        colorMode: 'light',
      });

      expect(colors.span({ value: null }).fill).toBe(NEUTRAL);
      expect(colors.span(undefined).fill).toBe(NEUTRAL);
    });

    test('an authored range pins the colours and orders the legend', () => {
      const colors = buildWaterfallColors({
        events: [span('a', { value: 'Ok' }), span('b', { value: 'Error' })],
        channel: {
          kind: 'categorical',
          scale: { type: 'categorical', domain: ['Ok', 'Error'], range: ['#0a0', '#a00'] },
        },
        colorMode: 'light',
      });

      expect(colors.span({ value: 'Ok' }).fill).toBe('#0a0');
      expect(colors.span({ value: 'Error' }).fill).toBe('#a00');
      expect(colors.legend).toEqual([
        { label: 'Ok', text: 'Ok', color: '#0a0' },
        { label: 'Error', text: 'Error', color: '#a00' },
      ]);
    });

    test('a numeric channel ramps and lists no discrete entries', () => {
      const events = [span('a', { value: 0 }), span('b', { value: 50 }), span('c', { value: 100 })];
      const colors = buildWaterfallColors({
        events,
        channel: { kind: 'numeric' },
        colorMode: 'light',
      });

      const low = colors.span({ value: 0 }).fill;
      const high = colors.span({ value: 100 }).fill;
      expect(low).not.toBe(high);
      // A plain ramp has no bins to enumerate.
      expect(colors.legend).toEqual([]);
    });

    test('a threshold domain gets a binned legend', () => {
      const colors = buildWaterfallColors({
        events: [span('a', { value: 5 }), span('b', { value: 500 })],
        channel: {
          kind: 'numeric',
          scale: { type: 'threshold', domain: [100, 1000] },
        },
        colorMode: 'light',
      });

      expect(colors.legend.map((entry) => entry.label)).toEqual(['< 100', '100–1K', '≥ 1K']);
    });

    test('a semantic token keeps the palette treatment, so the row can scope it', () => {
      const colors = buildWaterfallColors({
        events: [span('a', { token: 'error' })],
        channel: undefined,
        colorMode: 'light',
      });

      expect(colors.span({ token: 'error' })).toEqual({
        palette: 'red',
        fill: 'colorPalette.solid',
        ink: 'colorPalette.contrast',
      });
      // The neutral token is the calm fill, not gray's loud `.solid`.
      expect(colors.span({ token: 'muted' })).toEqual({
        palette: 'gray',
        fill: NEUTRAL,
        ink: 'bg',
      });
    });

    test('the canvas fill is a concrete value on both paths', () => {
      const colors = buildWaterfallColors({
        events: [span('a', { value: 'frontend' })],
        channel: { kind: 'categorical' },
        colorMode: 'light',
      });

      // A token would resolve to nothing in the minimap's cascade-less canvas.
      expect(colors.spanCanvasFill({ token: 'error' })).toMatch(/^var\(--chakra-colors-/);
      expect(colors.spanCanvasFill(undefined)).toBe('var(--chakra-colors-fg-muted)');
      expect(colors.spanCanvasFill({ value: 'frontend' })).not.toContain('fg.muted');
    });
  });
});
