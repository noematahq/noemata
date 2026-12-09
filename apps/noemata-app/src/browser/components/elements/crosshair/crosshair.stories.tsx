import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { PlotAnnotation } from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import { TIME_BUCKET } from '@noemata/frames/shared/db/frame_runtime.ts';
import { Table } from '@noemata/table/table.ts';
import { ElementStory } from '../testing/element_story.tsx';

/**
 * Exercises the cross-chart crosshair, tooltip, and time-brushing on a page
 * with two temporal-x line charts (so hovering one shows a synced crosshair on
 * both) plus a non-temporal bar chart (which must NOT show a crosshair). A
 * writable `_timerange` binding + the `@block/timerange` picker make a brush
 * visible: dragging on a time chart overwrites the range shown in the picker.
 */
const meta = preview.meta({
  title: 'Crosshair',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

/** One per-minute timestamp grid over the last hour, as ISO strings. */
function ticks(): string[] {
  const now = Date.now();
  return Array.from({ length: 60 }, (_, i) => new Date(now - (60 - i) * 60_000).toISOString());
}

function latencyRows() {
  return ticks().map((ts, i) => ({
    ts,
    p50: Math.round(120 + Math.sin(i / 7) * 28 + Math.random() * 14),
    p99: Math.round(380 + Math.sin(i / 9) * 80 + Math.random() * 40),
  }));
}

function throughputRows() {
  return ticks().map((ts, i) => ({
    ts,
    rps: Math.round(900 + Math.sin(i / 5) * 180 + Math.random() * 60),
  }));
}

/**
 * Annotations dropped onto the latency panel to exercise the crosshair against
 * annotation marks — a deploy point rule, an alert-window range, and an SLO
 * threshold. Hover the deploy to see its version + notes appear in the
 * tooltip card next to the p50/p99 series; hover inside the alert window to
 * see the incident title + team.
 */
function latencyAnnotations(): PlotAnnotation[] {
  const deployAt = new Date(Date.now() - 24 * 60_000).toISOString();
  const firedAt = new Date(Date.now() - 42 * 60_000).toISOString();
  const recoveredAt = new Date(Date.now() - 18 * 60_000).toISOString();
  return [
    {
      point: {
        from: {
          '@expr/data_table': [{ at: deployAt, version: 'v2.14.1', notes: 'canary → 100%' }],
        },
        x: 'at',
        line: { literal: 'dashed' },
        color: { severity: { literal: 'info' } },
        label: 'version',
        detail: 'notes',
      },
    },
    {
      range: {
        from: {
          '@expr/data_table': [
            { fired: firedAt, recovered: recoveredAt, name: 'High p99 latency', team: 'checkout' },
          ],
        },
        x1: 'fired',
        x2: 'recovered',
        color: { severity: { literal: 'critical' } },
        fill_opacity: 0.1,
        label: 'name',
        detail: 'team',
      },
    },
    {
      threshold: {
        at: { above: 480 },
        color: { severity: { literal: 'warning' } },
        line: { literal: 'dashed' },
        breach_opacity: 0.06,
        label: { literal: 'SLO 480 ms' },
      },
    },
  ];
}

function requestsByService() {
  return [
    { service: 'gateway', requests: 14_200 },
    { service: 'cache', requests: 12_600 },
    { service: 'api', requests: 9_800 },
    { service: 'auth', requests: 5_400 },
    { service: 'checkout', requests: 4_200 },
    { service: 'search', requests: 3_100 },
  ];
}

function crosshairBlock(): Block {
  return {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: {
          '@expr/state': {
            defaults: {
              '@expr/timerange': { from: { value: -1, unit: 'hours' }, label: 'Last 1 hour' },
            },
          },
        },
      },
      '@block/page': {
        title: 'Crosshair / brushing',
        '@block/grid': {
          cols: 2,
          items: [
            { cols: 2, rows: 1, '@block/timerange': {} },
            {
              cols: 1,
              rows: 5,
              '@block/panel': {
                title: 'Latency (p50 / p99)',
                '@block/plot': {
                  multi: {
                    from: { '@expr/data_table': latencyRows() },
                    scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
                    marks: [
                      { line_y: { x: 'ts', y: 'p99', color: { literal: 'tomato' } } },
                      { line_y: { x: 'ts', y: 'p50', color: { literal: 'steelblue' } } },
                    ],
                    annotations: latencyAnnotations(),
                  },
                },
              },
            },
            {
              cols: 1,
              rows: 5,
              '@block/panel': {
                title: 'Throughput (req/s)',
                '@block/plot': {
                  line_y: {
                    from: { '@expr/data_table': throughputRows() },
                    x: 'ts',
                    y: 'rps',
                    color: { literal: 'mediumseagreen' },
                    scales: { x: { type: 'utc' }, y: { label: 'req/s' } },
                  },
                },
              },
            },
            {
              cols: 2,
              rows: 4,
              '@block/panel': {
                title: 'Requests by service (non-time x — no crosshair)',
                '@block/plot': {
                  bar_x: {
                    from: { '@expr/data_table': requestsByService() },
                    x: 'requests',
                    y: 'service',
                    color: 'service',
                    scales: { x: { label: 'Requests' }, color: { scheme: 'tableau10' } },
                  },
                },
              },
            },
          ],
        },
      },
    },
  };
}

export const Crosshair = meta.story({
  name: 'Crosshair + brushing',
  render: () => <ElementStory block={crosshairBlock()} />,
});

/** The same page authored with `@block/plot` — verifies the clean element inherits the crosshair. */
function crosshairPlotBlock(): Block {
  return {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: {
          '@expr/state': {
            defaults: {
              '@expr/timerange': { from: { value: -1, unit: 'hours' }, label: 'Last 1 hour' },
            },
          },
        },
      },
      '@block/page': {
        title: 'Crosshair / brushing (plot)',
        '@block/grid': {
          cols: 2,
          items: [
            { cols: 2, rows: 1, '@block/timerange': {} },
            {
              cols: 1,
              rows: 5,
              '@block/panel': {
                title: 'Latency (p50 / p99)',
                '@block/plot': {
                  multi: {
                    from: { '@expr/data_table': latencyRows() },
                    scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
                    marks: [
                      { line_y: { x: 'ts', y: 'p99', color: { literal: 'tomato' } } },
                      { line_y: { x: 'ts', y: 'p50', color: { literal: 'steelblue' } } },
                    ],
                    annotations: latencyAnnotations(),
                  },
                },
              },
            },
            {
              cols: 1,
              rows: 5,
              '@block/panel': {
                title: 'Throughput (req/s)',
                '@block/plot': {
                  line_y: {
                    from: { '@expr/data_table': throughputRows() },
                    x: 'ts',
                    y: 'rps',
                    color: { literal: 'mediumseagreen' },
                    scales: { x: { type: 'utc' }, y: { label: 'req/s' } },
                  },
                },
              },
            },
            {
              cols: 2,
              rows: 4,
              '@block/panel': {
                title: 'Requests by service (non-time x — no crosshair)',
                '@block/plot': {
                  bar_x: {
                    from: { '@expr/data_table': requestsByService() },
                    x: 'requests',
                    y: 'service',
                    color: 'service',
                    scales: {
                      x: { label: 'Requests' },
                      color: { scheme: 'tableau10' },
                    },
                  },
                },
              },
            },
          ],
        },
      },
    },
  };
}

export const CrosshairPlot = meta.story({
  name: 'Crosshair + brushing (plot)',
  render: () => <ElementStory block={crosshairPlotBlock()} />,
});

/** Log-spaced latency grid, matching the `roundDown(…)` buckets the packs use. */
const LATENCY_BUCKETS = [0, 1, 3, 10, 30, 100, 300, 1000, 3000, 10000, 30000];

/**
 * A latency distribution: one row per (minute, bucket) on the time axis, so the
 * cell lowers to the bucket-wide heatmap the packs render. Most requests sit in
 * the middle bands, with a thin tail up top.
 */
function latencyDistribution() {
  const now = Date.now();
  const rows = Array.from({ length: 60 }, (_, minute) =>
    LATENCY_BUCKETS.map((bucket, band) => ({
      // A real bucketed query returns a DateTime here; the temporal column plus
      // the stamped context are what make the cell lower to a bucket-wide
      // heatmap on a utc axis.
      [TIME_BUCKET]: new Date(now - (60 - minute) * 60_000),
      Bucket: bucket,
      Requests: Math.max(
        0,
        Math.round(
          4000 * Math.exp(-((band - 5 - Math.sin(minute / 8)) ** 2) / 2) + Math.random() * 50,
        ),
      ),
    })),
  ).flat();
  const window = { start: now - 60 * 60_000, end: now };
  return Table.fromDocuments(rows).withTimeContext({
    window,
    effective: window,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: TIME_BUCKET, interval: { value: 1, unit: 'minutes' } },
  });
}

/**
 * The distribution chart: a heatmap tooltip (one row per band of the hovered
 * column) and the two-axis brush — dragging commits the swept time range to the
 * picker and the swept bands as a `DurationMs` range filter in the bar.
 */
function distributionBlock(): Block {
  return {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: {
          '@expr/state': {
            defaults: {
              '@expr/timerange': { from: { value: -1, unit: 'hours' }, label: 'Last 1 hour' },
            },
          },
        },
      },
      '@block/filter_context': {
        '@block/page': {
          title: 'Distribution brushing',
          '@block/grid': {
            cols: 2,
            items: [
              { cols: 1, rows: 1, '@block/timerange': {} },
              { cols: 1, rows: 1, '@block/filter_bar': {} },
              {
                cols: 2,
                rows: 6,
                '@block/plot': {
                  cell: {
                    title: 'Latency distribution',
                    from: { '@expr/data_table': latencyDistribution() },
                    y: 'Bucket',
                    color: 'Requests',
                    border_radius: 0,
                    scales: {
                      y: {
                        label: 'Duration',
                        domain: LATENCY_BUCKETS,
                        reverse: true,
                        format: { duration: { input: 'milliseconds' } },
                        brush: { filter: { field: 'DurationMs' } },
                      },
                      // The measure is colour-encoded, so its readout formats
                      // through the colour scale — here, counts in full.
                      color: {
                        scheme: 'blues',
                        unknown: 'transparent',
                        format: { number: { compact: false } },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
  };
}

export const Distribution = meta.story({
  name: 'Distribution (heatmap tooltip + 2-axis brush)',
  render: () => <ElementStory block={distributionBlock()} />,
});
