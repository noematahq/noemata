import { describe, expect, it } from 'vitest';
import * as Plot from '@observablehq/plot';
import { system } from '@noemata/ui';
import { Table } from '@noemata/table/table.ts';
import {
  CHART_PALETTES,
  chartPaletteEntryValue,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import {
  CATEGORICAL_COLOR_COUNT,
  categoricalColorValue,
} from '@noemata/frames/shared/blocks/runtime/categorical_palette.ts';
import { lowerPlotScales } from '@noemata/frames/shared/blocks/nodes/blocks/plot/lower_plot_scales.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { buildScaleOptions } from './build_scale_options.ts';
import { toPlotMark } from './to_plot_mark.ts';

// @vitest-environment jsdom
// The named-palette contract, app side. (1) Every palette entry / semantic
// colour frames can author resolves to a `colors.chart.*` token in the design
// system, and the CSS variable frames derives is exactly the one Chakra emits
// for that token — the two halves of the vocabulary can't drift. (2) A lowered
// palette range / semantic mark colour survives the whole render path into the
// SVG Plot produces: `var(--chakra-colors-chart-…)` is a concrete CSS colour
// to Plot (its `isColor` accepts `var(…)`), applied verbatim as fill/stroke.

/** The emitted CSS variable reference for a `colors.*` token path, or undefined. */
function tokenVar(path: string): string | undefined {
  return system.tokens.getByName(path)?.extensions.cssVar?.ref;
}

describe('chart palette tokens (frames ↔ design system contract)', () => {
  it('defines a theme token for every palette entry, at the variable frames derives', () => {
    const expected = Object.fromEntries([
      ...Object.entries(CHART_PALETTES).flatMap(([palette, entries]) =>
        entries.map((entry) => [
          `colors.chart.${palette}.${entry.toLowerCase()}`,
          chartPaletteEntryValue(palette as keyof typeof CHART_PALETTES, entry),
        ]),
      ),
    ]);
    const actual = Object.fromEntries(Object.keys(expected).map((path) => [path, tokenVar(path)]));
    expect(actual).toEqual(expected);
  });

  it('emits the variables with the pack-era colours (exact values preserved)', () => {
    const css = JSON.stringify(system.getTokenCss());
    const expected: Record<string, string> = {
      '--chakra-colors-chart-success': '#16a34a',
      '--chakra-colors-chart-warning': '#f59e0b',
      '--chakra-colors-chart-error': '#dc2626',
      '--chakra-colors-chart-info': '#3b82f6',
      '--chakra-colors-chart-muted': '#9ca3af',
      '--chakra-colors-chart-severity-fatal': '#881337',
      '--chakra-colors-chart-severity-debug': '#6b7280',
      '--chakra-colors-chart-severity-unspecified': '#64748b',
      '--chakra-colors-chart-signal-metrics': '#8b5cf6',
    };
    const actual = Object.fromEntries(
      Object.entries(expected).map(([cssVar]) => {
        const match = css.match(new RegExp(`"${cssVar}":"([^"]+)"`));
        return [cssVar, match?.[1]];
      }),
    );
    expect(actual).toEqual(expected);
  });

  it('defines a theme token for every categorical ramp slot, at the variable frames derives', () => {
    const expected = Object.fromEntries(
      Array.from({ length: CATEGORICAL_COLOR_COUNT }, (_, index) => [
        `colors.chart.categorical.${index + 1}`,
        categoricalColorValue(index),
      ]),
    );
    const actual = Object.fromEntries(Object.keys(expected).map((path) => [path, tokenVar(path)]));
    expect(actual).toEqual(expected);
  });

  it('gives the categorical ramp exactly Plot’s own observable10 colours', () => {
    // The whole design rests on this equality: a chart that opts into a shared
    // scale draws from these tokens, while one that doesn't lets Plot pick from
    // its built-in default. They must be the same ramp or the two disagree.
    const plotRange = Plot.scale({
      color: {
        type: 'categorical',
        domain: Array.from({ length: CATEGORICAL_COLOR_COUNT }, (_, index) => index),
      },
    }).range as string[];

    const css = JSON.stringify(system.getTokenCss());
    const tokenValue = (slot: number): string | undefined =>
      css.match(new RegExp(`"--chakra-colors-chart-categorical-${slot}":"([^"]+)"`))?.[1];

    const actual = Array.from({ length: CATEGORICAL_COLOR_COUNT }, (_, index) =>
      tokenValue(index + 1),
    );
    expect(actual).toEqual(plotRange.slice(0, CATEGORICAL_COLOR_COUNT));
  });
});

describe('chart palette render (palette reaches Plot as concrete colours)', () => {
  it('renders palette-ranged bars with the theme-token fills', () => {
    const lowered = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { color: 'categorical' },
        },
      ],
      {
        color: { range: { palette: 'severity' } },
      },
    );

    const table = Table.fromDocuments([
      { Severity: 'error', Count: 3 },
      { Severity: 'warn', Count: 5 },
    ]);
    const entry: MarkWithDataTable = {
      mark: { barY: { x: 'Severity', y: 'Count', fill: 'Severity' } } as never,
      table,
    };

    const plot = Plot.plot({
      marks: [toPlotMark(entry)],
      color: buildScaleOptions(lowered.color),
    });

    const fills = Array.from(plot.querySelectorAll('g[aria-label="bar"] rect')).map((rect) =>
      rect.getAttribute('fill'),
    );
    expect(fills.sort()).toEqual([
      'var(--chakra-colors-chart-severity-error)',
      'var(--chakra-colors-chart-severity-warn)',
    ]);
  });

  it('renders a constant mark colour as the rule stroke', () => {
    const entry: MarkWithDataTable = {
      mark: {
        ruleY: { y: 'Limit', stroke: { literal: 'var(--chakra-colors-fg-error)' } },
      } as never,
      table: Table.fromDocuments([{ Limit: 100 }]),
    };

    const plot = Plot.plot({ marks: [toPlotMark(entry)] });
    // A constant colour lands on the mark's `g` (per-datum attrs stay unset).
    const strokes = Array.from(plot.querySelectorAll('g[aria-label="rule"]')).map((g) =>
      g.getAttribute('stroke'),
    );
    expect(strokes).toEqual(['var(--chakra-colors-fg-error)']);
  });
});
