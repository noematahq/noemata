import type { ReactElement } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { PlotAnnotation } from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import { ElementStory } from '../testing/element_story.tsx';

/**
 * `@block/plot` annotation stories. Each renders the plot end-to-end through
 * the reducer, so the on-screen result is exactly what an authored dashboard
 * produces. Compare against `Explorations/Chart annotations` (design mocks)
 * to see the productionised version of each variant.
 */
const meta = preview.meta({
  title: '@element/plot/annotations',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

const NOW = new Date('2024-01-15T14:00:00Z').getTime();
const MINUTE = 60_000;

/** A three-hour latency curve at minute buckets, with a mid-window bump. */
function latencyRows(): Array<{ timestamp: Date; value: number }> {
  const count = 180;
  return Array.from({ length: count }, (_, i) => {
    const t = NOW + i * MINUTE;
    const baseline = 200;
    const bumpCentre = count * 0.55;
    const bumpWidth = 25;
    const bumpHeight = 280;
    const bump = Math.exp(-((i - bumpCentre) ** 2) / (2 * bumpWidth * bumpWidth)) * bumpHeight;
    return { timestamp: new Date(t), value: baseline + bump + (i % 5) * 4 };
  });
}

const LATENCY = latencyRows();

const ALERT_FIRED = new Date(NOW + 90 * MINUTE);
const ALERT_RECOVERED = new Date(NOW + 150 * MINUTE);
const DEPLOY_1 = new Date(NOW + 20 * MINUTE);
const DEPLOY_2 = new Date(NOW + 120 * MINUTE);

/** Wrap a `@block/plot` in the ElementStory harness. */
function plot(block: Block): ReactElement {
  return <ElementStory block={block} />;
}

/** Vertical severity rule at each row's `x`, drawn on top of a latency line. */
export const PointRules = meta.story({
  name: 'Point rules — deploys',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-muted)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              point: {
                from: {
                  '@expr/data_table': [
                    { at: DEPLOY_1, version: 'v2.14.1', notes: 'canary → 100%' },
                    { at: DEPLOY_2, version: 'v2.14.2', notes: 'rollout 4 m' },
                  ],
                },
                x: 'at',
                line: { literal: 'dashed' },
                color: { severity: { literal: 'info' } },
                label: 'version',
                detail: 'notes',
              },
            },
          ],
        },
      },
    }),
});

/** Two edge rules and a tinted band between them — one alert instance. */
export const RangeBand = meta.story({
  name: 'Range band — alert window',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-info)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              range: {
                from: {
                  '@expr/data_table': [{ fired: ALERT_FIRED, recovered: ALERT_RECOVERED }],
                },
                x1: 'fired',
                x2: 'recovered',
                color: { severity: { literal: 'critical' } },
                fill_opacity: 0.08,
                label: { literal: 'High p95 latency' },
              },
            },
            {
              point: {
                from: { '@expr/data_table': [{ at: ALERT_FIRED }] },
                x: 'at',
                color: { severity: { literal: 'critical' } },
              },
            },
            {
              point: {
                from: { '@expr/data_table': [{ at: ALERT_RECOVERED }] },
                x: 'at',
                line: { literal: 'dashed' },
                color: { severity: { literal: 'neutral' } },
              },
            },
          ],
        },
      },
    }),
});

/** A dashed horizontal SLO line — the constant-only case, no `from`. */
export const ThresholdAbove = meta.story({
  name: 'Threshold — above',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-info)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              threshold: {
                at: { above: 400 },
                color: { severity: { literal: 'warning' } },
                label: { literal: 'SLO 400 ms' },
              },
            },
          ],
        },
      },
    }),
});

/** SLO line + tinted breach region above it. */
export const ThresholdBreach = meta.story({
  name: 'Threshold — above with breach fill',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-info)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              threshold: {
                at: { above: 400 },
                color: { severity: { literal: 'critical' } },
                breach_opacity: 0.08,
              },
            },
          ],
        },
      },
    }),
});

/** Two rules bounding a desired band. */
export const ThresholdBetween = meta.story({
  name: 'Threshold — between',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-muted)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              threshold: {
                at: { between: [250, 400] },
                color: { severity: { literal: 'ok' } },
                line: { literal: 'dashed' },
                breach_opacity: 0.08,
              },
            },
          ],
        },
      },
    }),
});

/** Every variant in one plot, over a shared time axis. */
export const Combined = meta.story({
  name: 'Combined — window + threshold + deploys',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-muted)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              range: {
                from: {
                  '@expr/data_table': [{ fired: ALERT_FIRED, recovered: ALERT_RECOVERED }],
                },
                x1: 'fired',
                x2: 'recovered',
                color: { severity: { literal: 'critical' } },
                fill_opacity: 0.12,
              },
            },
            {
              threshold: {
                at: { above: 400 },
                color: { severity: { literal: 'warning' } },
                breach_opacity: 0.08,
              },
            },
            {
              point: {
                from: { '@expr/data_table': [{ at: DEPLOY_1 }, { at: DEPLOY_2 }] },
                x: 'at',
                line: { literal: 'dashed' },
                color: { severity: { literal: 'info' } },
              },
            },
          ],
        },
      },
    }),
});

/** A `multi` plot that authors annotations at the whole-plot position. */
export const OnMulti = meta.story({
  name: 'Annotations on multi',
  render: () =>
    plot({
      '@block/plot': {
        multi: {
          from: { '@expr/data_table': LATENCY },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          marks: [
            { area_y: { x: 'timestamp', y: 'value', fill_opacity: 0.15 } },
            { line_y: { x: 'timestamp', y: 'value' } },
          ],
          annotations: [
            {
              range: {
                from: {
                  '@expr/data_table': [{ fired: ALERT_FIRED, recovered: ALERT_RECOVERED }],
                },
                x1: 'fired',
                x2: 'recovered',
                color: { severity: { literal: 'critical' } },
                fill_opacity: 0.1,
              },
            },
            {
              threshold: {
                at: { above: 400 },
                color: { severity: { literal: 'warning' } },
                breach_opacity: 0.06,
              },
            },
          ],
        },
      },
    }),
});

const DEPLOY_A = new Date(NOW + 30 * MINUTE);
const DEPLOY_B = new Date(NOW + 75 * MINUTE);
const DEPLOY_C = new Date(NOW + 130 * MINUTE);

function withAnnotations(annotations: PlotAnnotation[]): Block {
  return {
    '@block/plot': {
      line_y: {
        from: { '@expr/data_table': LATENCY },
        x: 'timestamp',
        y: 'value',
        color: { literal: 'var(--chakra-colors-chart-muted)' },
        scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
        annotations,
      },
    },
  };
}

/**
 * Point markers side-by-side. Filled `dot` is the default; `ring` is stroke-
 * only for a marker without competing with the series colour; `none` opts out.
 */
export const PointMarkerVariants = meta.story({
  name: 'Point — marker variants (dot / ring / none)',
  render: () =>
    plot(
      withAnnotations([
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_A }] },
            x: 'at',
            marker: 'dot',
            color: { severity: { literal: 'info' } },
            label: { literal: 'dot' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_B }] },
            x: 'at',
            marker: 'ring',
            color: { severity: { literal: 'info' } },
            label: { literal: 'ring' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_C }] },
            x: 'at',
            marker: 'none',
            color: { severity: { literal: 'info' } },
            label: { literal: 'none' },
          },
        },
      ]),
    ),
});

/** All three point line styles at once. */
export const PointLineStyles = meta.story({
  name: 'Point — line styles (solid / dashed / dotted)',
  render: () =>
    plot(
      withAnnotations([
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_A }] },
            x: 'at',
            line: { literal: 'solid' },
            color: { severity: { literal: 'critical' } },
            label: { literal: 'solid' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_B }] },
            x: 'at',
            line: { literal: 'dashed' },
            color: { severity: { literal: 'warning' } },
            label: { literal: 'dashed' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_C }] },
            x: 'at',
            line: { literal: 'dotted' },
            color: { severity: { literal: 'info' } },
            label: { literal: 'dotted' },
          },
        },
      ]),
    ),
});

/** One point per severity so a designer can compare tones side-by-side. */
export const PointSeverities = meta.story({
  name: 'Point — every severity',
  render: () => {
    const severities = ['critical', 'warning', 'ok', 'info', 'neutral'] as const;
    return plot(
      withAnnotations(
        severities.map((severity, i) => ({
          point: {
            from: {
              '@expr/data_table': [{ at: new Date(NOW + (20 + i * 30) * MINUTE) }],
            },
            x: 'at',
            color: { severity },
            label: { literal: severity },
          },
        })),
      ),
    );
  },
});

/**
 * A single query with per-row severity — every deploy carries its own severity
 * column, mapped through the annotation palette. Renders one rule per row,
 * partitioned by severity so each takes its own colour.
 */
export const PointColumnSeverity = meta.story({
  name: 'Point — column-driven label + detail',
  render: () =>
    plot(
      withAnnotations([
        {
          point: {
            from: {
              '@expr/data_table': [
                { at: DEPLOY_A, version: 'v2.14.1', notes: 'canary → 100%' },
                { at: DEPLOY_B, version: 'v2.14.2', notes: 'rollout 4 m' },
                { at: DEPLOY_C, version: 'v2.14.3', notes: 'hotfix' },
              ],
            },
            x: 'at',
            color: { severity: { literal: 'info' } },
            label: 'version',
            detail: 'notes',
          },
        },
      ]),
    ),
});

/** Threshold at a lower bound, with breach shading below. */
export const ThresholdBelow = meta.story({
  name: 'Threshold — below',
  render: () =>
    plot(
      withAnnotations([
        {
          threshold: {
            at: { below: 220 },
            color: { severity: { literal: 'warning' } },
            label: { literal: 'floor 220 ms' },
            breach_opacity: 0.08,
          },
        },
      ]),
    ),
});

/**
 * Two thresholds at the edges of a desired band, with breach shading OUTSIDE.
 * `outside` is a stricter version of `between` — it faults when the reading
 * leaves the band on either side.
 */
export const ThresholdOutside = meta.story({
  name: 'Threshold — outside',
  render: () =>
    plot(
      withAnnotations([
        {
          threshold: {
            at: { outside: [250, 450] },
            color: { severity: { literal: 'critical' } },
            label: { literal: 'range 250–450 ms' },
            breach_opacity: 0.06,
          },
        },
      ]),
    ),
});

/**
 * One deploy at the far right of the plot — the caption cannot fit to the
 * right of the marker without overflowing the frame, so the render transform
 * flips it to the left. A second deploy near the middle stays on its right.
 */
export const PointCaptionOverflow = meta.story({
  name: 'Point — caption flips when it would overflow',
  render: () =>
    plot(
      withAnnotations([
        {
          point: {
            from: { '@expr/data_table': [{ at: new Date(NOW + 60 * MINUTE) }] },
            x: 'at',
            color: { severity: { literal: 'info' } },
            label: { literal: 'fits right' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: new Date(NOW + 175 * MINUTE) }] },
            x: 'at',
            color: { severity: { literal: 'critical' } },
            label: { literal: 'flips left' },
          },
        },
      ]),
    ),
});

/**
 * Each marker style (dot / ring / none) paired with a caption, in both the
 * default "fits right" position and the flipped-to-the-left position at the
 * right edge — so the caption's vertical centring on the marker centre and the
 * mirror-image flip position are visible for every marker.
 */
export const PointCaptionAlignment = meta.story({
  name: 'Point — caption alignment across markers',
  render: () => {
    const rightEdge = new Date(NOW + 175 * MINUTE);
    return plot(
      withAnnotations([
        {
          point: {
            from: { '@expr/data_table': [{ at: new Date(NOW + 15 * MINUTE) }] },
            x: 'at',
            marker: 'dot',
            color: { severity: { literal: 'info' } },
            label: { literal: 'dot right' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: new Date(NOW + 60 * MINUTE) }] },
            x: 'at',
            marker: 'ring',
            color: { severity: { literal: 'warning' } },
            label: { literal: 'ring right' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: new Date(NOW + 105 * MINUTE) }] },
            x: 'at',
            marker: 'none',
            color: { severity: { literal: 'ok' } },
            label: { literal: 'none right' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: rightEdge }] },
            x: 'at',
            marker: 'dot',
            color: { severity: { literal: 'critical' } },
            label: { literal: 'dot flipped' },
          },
        },
      ]),
    );
  },
});

/** A range annotation with a literal caption centred on the range midpoint. */
export const RangeWithLabel = meta.story({
  name: 'Range — labelled window',
  render: () =>
    plot(
      withAnnotations([
        {
          range: {
            from: {
              '@expr/data_table': [{ fired: ALERT_FIRED, recovered: ALERT_RECOVERED }],
            },
            x1: 'fired',
            x2: 'recovered',
            color: { severity: { literal: 'critical' } },
            fill_opacity: 0.1,
            label: { literal: 'Alert window' },
          },
        },
      ]),
    ),
});

/**
 * A labelled point paired with a labelled range — the deploy that shipped the
 * regression, and the alert window it opened. Both captions share the same
 * top-edge y anchor (`frameAnchor: 'top'` with no `dy`), so the deploy
 * caption sits at the marker's centre and the range caption sits centred on
 * the rect's top edge. When two captions overlap, hovering one raises it to
 * the front so it becomes readable.
 */
export const RangeAndPointLabelled = meta.story({
  name: 'Range + point — labelled together',
  render: () =>
    plot(
      withAnnotations([
        {
          range: {
            from: {
              '@expr/data_table': [{ fired: ALERT_FIRED, recovered: ALERT_RECOVERED }],
            },
            x1: 'fired',
            x2: 'recovered',
            color: { severity: { literal: 'critical' } },
            fill_opacity: 0.1,
            label: { literal: 'Alert window' },
          },
        },
        {
          point: {
            from: { '@expr/data_table': [{ at: DEPLOY_A }] },
            x: 'at',
            color: { severity: { literal: 'info' } },
            label: { literal: 'v2.14.1' },
          },
        },
      ]),
    ),
});

/**
 * `changes: true` on a series mark. The reducer's `changesToAnnotation`
 * sugar synthesizes one annotation reading from `@expr/query`-over-
 * `@expr/changes` — per-row severity through the palette, per-row line
 * style from the wrapper query's `_line` column, tooltip label from the
 * `kind` column. Compare against `ChangesAuthored` for the hand-written
 * equivalent.
 */
export const ChangesSugar = meta.story({
  name: 'Changes — `changes: true` sugar',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-muted)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          changes: true,
        },
      },
    }),
});

/**
 * The same annotation, written by hand. Any author can wrap
 * `@expr/changes` in a query that adds computed color / line columns and
 * point the annotation at the result — `changes: true` is only the
 * shorthand for this exact pattern.
 */
export const ChangesAuthored = meta.story({
  name: 'Changes — hand-authored equivalent',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': LATENCY },
          x: 'timestamp',
          y: 'value',
          color: { literal: 'var(--chakra-colors-chart-muted)' },
          scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          annotations: [
            {
              point: {
                from: {
                  '@expr/query': {
                    from: {
                      '@expr/changes': {
                        from: { '@expr/data_table': LATENCY },
                        value: 'value',
                        along: 'timestamp',
                      },
                    },
                    where: "kind IS NOT NULL AND kind != 'non_stationary'",
                  },
                },
                x: 'timestamp',
                color: { severity: 'severity' },
                label: 'kind',
                marker: 'none',
              },
            },
          ],
        },
      },
    }),
});
