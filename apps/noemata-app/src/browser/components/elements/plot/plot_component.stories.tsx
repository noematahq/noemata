import { preview } from '@noemata/stories/.storybook/preview.ts';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { Table } from '@noemata/table/table.ts';
import { q } from '@noemata/sql/query_node.ts';
import { TIME_BUCKET } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { settleQuery } from '../testing/settle_query.ts';
import { TransitionHarness } from '../testing/transition_harness.tsx';

/**
 * Side-by-side reproductions of the `@element/plot` stories, authored as
 * `@block/plot` so each renders through the full plot stack (reducer →
 * `@element/plot` → `PlotComponent`). Compare against the `@element/plot`
 * stories of the same name.
 */
const meta = preview.meta({
  title: '@element/plot',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

/**
 * Stamp fixture rows with the time context a minute-bucketed query result
 * carries, so the reducer's densify and over-time steps see a bucketed source.
 */
function bucketedTable(rows: Record<string, unknown>[], window: { start: number; end: number }) {
  return Table.fromDocuments(rows).withTimeContext({
    window,
    effective: window,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: TIME_BUCKET, interval: { value: 1, unit: 'minutes' } },
  });
}

/** Mock view with a single table — exercised by stories that go through a query. */
const MOCK_VIEW: ParameterizedViewNode = parameterizedViewOf({
  spans: { table: 'spans', timestamp: q.cached.syntax.expression('Timestamp'), scalars: new Map() },
});

/** Simulate monthly revenue data. */
function generateMonthlyRevenue() {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return months.map((month) => ({
    month,
    revenue: Math.round(40000 + Math.random() * 60000),
  }));
}

/** Simulate a time series of latency samples. */
function generateTimeSeries(n: number, baseLine: number, noise: number) {
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => ({
    timestamp: new Date(now - (n - i) * 60_000),
    value: baseLine + (Math.random() - 0.5) * noise + Math.sin(i / 10) * noise * 0.3,
  }));
}

/** Simulate a scatter plot dataset with clustered data. */
function generateScatterData() {
  const clusters = [
    { cx: 30, cy: 25, group: 'A' },
    { cx: 70, cy: 65, group: 'B' },
    { cx: 45, cy: 80, group: 'C' },
  ];
  return clusters.flatMap(({ cx, cy, group }) =>
    Array.from({ length: 30 }, () => ({
      x: cx + (Math.random() - 0.5) * 30,
      y: cy + (Math.random() - 0.5) * 25,
      group,
      size: 2 + Math.random() * 8,
    })),
  );
}

/** Simulate stacked area data (three series over time). */
function generateStackedAreaData() {
  const now = Date.now();
  const series = ['errors', 'warnings', 'info'];
  return series.flatMap((level) =>
    Array.from({ length: 60 }, (_, i) => ({
      timestamp: new Date(now - (60 - i) * 60_000).toISOString(),
      count: Math.round(
        (level === 'errors' ? 5 : level === 'warnings' ? 20 : 50) +
          Math.random() * (level === 'errors' ? 10 : 30),
      ),
      level,
    })),
  );
}

/** Simulate per-service average latency. */
function generateAvgServiceLatency() {
  return ['web', 'api', 'db', 'cache', 'auth'].map((service) => ({
    service,
    avgLatency: Math.round(
      (service === 'db' ? 180 : service === 'cache' ? 25 : 55) + Math.random() * 40,
    ),
  }));
}

/** Simulate per-service status percentages, pre-normalized to sum to 100% per service. */
function generateServiceStatusPercentages() {
  const profiles: Record<string, Record<string, number>> = {
    web: { '2xx': 88, '3xx': 5, '4xx': 6, '5xx': 1 },
    api: { '2xx': 72, '3xx': 4, '4xx': 19, '5xx': 5 },
    auth: { '2xx': 65, '3xx': 2, '4xx': 30, '5xx': 3 },
    cache: { '2xx': 95, '3xx': 1, '4xx': 3, '5xx': 1 },
  };
  return ['web', 'api', 'auth', 'cache'].flatMap((service) =>
    Object.entries(profiles[service]).map(([status, pct]) => ({ service, status, pct })),
  );
}

/** Simulate per-region, per-service request counts — one row per (region × service). */
function generateRegionServiceCounts(regions = ['us-east', 'us-west', 'eu-west', 'ap-east']) {
  const base: Record<string, number> = { web: 4200, api: 3100, auth: 900 };
  return regions.flatMap((region) =>
    ['web', 'api', 'auth'].map((service) => ({
      region,
      service,
      requests: Math.round(base[service]! * (0.6 + Math.random() * 0.8)),
    })),
  );
}

/** The same counts split by environment — one row per (env × region × service), for a 2-D facet grid. */
function generateEnvRegionServiceCounts() {
  return ['prod', 'staging'].flatMap((env) =>
    generateRegionServiceCounts(['us-east', 'eu-west']).map((row) => ({ ...row, env })),
  );
}

/**
 * Simulate a sparse multi-series time series, stamped with the time context a
 * minute-bucketed query result carries — which is what tells the reducer to
 * densify a line / area / bar over it.
 */
function generateSparseSeries() {
  const now = Date.now();
  const ticks = 30;
  const timestamps = Array.from({ length: ticks }, (_, i) => now - (ticks - i) * 60_000);
  const series: Record<string, { keep: (i: number) => boolean; base: number }> = {
    web: { keep: (i) => i % 2 === 0, base: 100 },
    api: { keep: (i) => i % 3 !== 0, base: 200 },
    db: { keep: (i) => i > 10 && i < 25, base: 350 },
  };
  const rows = Object.entries(series).flatMap(([name, { keep, base }]) =>
    timestamps
      .map((ts, i) => ({ [TIME_BUCKET]: new Date(ts), series: name, value: base + i * 5, i }))
      .filter(({ i }) => keep(i))
      .map(({ i: _i, ...row }) => row),
  );
  return bucketedTable(rows, { start: now - ticks * 60_000, end: now });
}

/** Simulate many series over time, to exercise the legend's single-row overflow. */
function generateManySeries(seriesCount: number) {
  const now = Date.now();
  const ticks = 40;
  return Array.from(
    { length: seriesCount },
    (_, s) => `service-${String(s + 1).padStart(2, '0')}`,
  ).flatMap((service, s) =>
    Array.from({ length: ticks }, (_, i) => ({
      timestamp: new Date(now - (ticks - i) * 60_000).toISOString(),
      value: 50 + s * 12 + Math.sin(i / 6 + s) * 20 + Math.random() * 8,
      service,
    })),
  );
}

/** Simulate a latency heatmap: time bucket × log-scale duration bucket, count per cell. */
function generateLatencyHeatmap() {
  const now = Date.now();
  const timeBuckets = 12;
  const latencyBuckets = [1, 3, 10, 30, 100, 300, 1000, 3000, 10000];
  const baselineWeights = [5, 20, 60, 80, 40, 15, 5, 2, 1];
  const rows: Array<{ ts: string; latency: number; count: number }> = [];
  for (let ti = 0; ti < timeBuckets; ti++) {
    const d = new Date(now - (timeBuckets - ti) * 5 * 60_000);
    const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const incident = ti >= 5 && ti < 8;
    baselineWeights.forEach((weight, bi) => {
      const tailBoost = incident && bi >= 5 ? 6 : 1;
      const count = Math.round(weight * tailBoost * (0.7 + Math.random() * 0.6));
      rows.push({ ts, latency: latencyBuckets[bi], count });
    });
  }
  return rows;
}

/** Simulate a calendar punch card: ISO weekday (1–7) × hour-of-day, error counts. */
function generateCalendarHeatmap() {
  const rows: Array<{ dow: number; hour: number; errors: number }> = [];
  for (let dow = 1; dow <= 7; dow++) {
    const isWeekend = dow >= 6; // Sat = 6, Sun = 7 (ISO)
    for (let hour = 0; hour < 24; hour++) {
      const businessHours = Math.exp(-((hour - 13) ** 2) / 30);
      const intensity = isWeekend ? 0.2 : businessHours;
      rows.push({ dow, hour, errors: Math.round(intensity * 50 * (0.5 + Math.random())) });
    }
  }
  return rows;
}

/** The punch card at a coarser grain: ISO weekday × 4-hour block, request volume. */
function generateWeekday4h() {
  const rows: Array<{ dow: number; hour: number; requests: number }> = [];
  for (let dow = 1; dow <= 7; dow++) {
    const isWeekend = dow >= 6;
    for (let hour = 0; hour < 24; hour += 4) {
      const businessHours = Math.exp(-((hour - 12) ** 2) / 60);
      const intensity = isWeekend ? 0.25 : businessHours;
      rows.push({ dow, hour, requests: Math.round(intensity * 200 * (0.6 + Math.random() * 0.5)) });
    }
  }
  return rows;
}

/** Simulate a GitHub contribution year: one row per day, week column × ISO weekday row. */
function generateContributionYear() {
  const dayMs = 86_400_000;
  const today = new Date();
  const start = new Date(today.getTime() - 364 * dayMs);
  start.setDate(start.getDate() - start.getDay()); // back up to Sunday
  const startMs = start.getTime();

  const rows: Array<{ week: number; dow: number; count: number }> = [];
  for (let ms = startMs; ms <= today.getTime(); ms += dayMs) {
    const dayIndex = new Date(ms).getDay();
    const week = Math.floor((ms - startMs) / (7 * dayMs));
    const weekdayBias = dayIndex === 0 || dayIndex === 6 ? 0.35 : 1;
    const season = Math.sin(week / 6) * 0.5 + 0.5;
    rows.push({
      week,
      dow: ((dayIndex + 6) % 7) + 1, // ISO day-of-week (1 = Mon … 7 = Sun)
      count: Math.max(0, Math.round(weekdayBias * season * 12 * Math.random())),
    });
  }
  return rows;
}

/** 2D-binned span data: (time × duration) rectangles, coloured by status, opacity by count. */
function generateOutlierData() {
  const now = Date.now();
  const timeBins = 30;
  const durationBins = 12;
  const timeSpan = 90 * 60_000;
  const maxDuration = 900;
  const durationStep = maxDuration / durationBins;
  const timeStep = timeSpan / timeBins;
  const cells: Array<{
    x1: string;
    x2: string;
    y1: number;
    y2: number;
    status: string;
    count: number;
  }> = [];
  for (let ti = 0; ti < timeBins; ti++) {
    const t1 = now - timeSpan + ti * timeStep;
    const t2 = t1 + timeStep;
    for (let di = 0; di < durationBins; di++) {
      const d1 = di * durationStep;
      const d2 = d1 + durationStep;
      const midD = (d1 + d2) / 2;
      const errorRate = Math.min(0.8, midD / maxDuration);
      const status = Math.random() < errorRate ? 'error' : Math.random() < 0.85 ? 'ok' : 'unset';
      const count = Math.round(Math.exp(-midD / 150) * 40 * (0.5 + Math.random()));
      if (count > 0) {
        cells.push({
          x1: new Date(t1).toISOString(),
          x2: new Date(t2).toISOString(),
          y1: d1,
          y2: d2,
          status,
          count,
        });
      }
    }
  }
  return cells;
}

/** Sparse 4×4 grid: only the diagonal + a couple of off-diagonal cells are populated. */
function generateSparseHeatmap() {
  const present: Array<[string, string, number]> = [
    ['A', '1', 8],
    ['B', '2', 14],
    ['C', '3', 21],
    ['D', '4', 30],
    ['A', '4', 5],
    ['D', '1', 3],
  ];
  return present.map(([x, y, v]) => ({ x, y, v }));
}

export const BarChart = meta.story({
  name: 'Bar chart',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_y: {
            from: { '@expr/data_table': generateMonthlyRevenue() },
            x: 'month',
            y: 'revenue',
            color: { literal: 'steelblue' },
            scales: { y: { label: 'Revenue ($)' } },
          },
        },
      }}
    />
  ),
});

export const LineChart = meta.story({
  name: 'Line chart',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': generateTimeSeries(120, 200, 50) },
            x: 'timestamp',
            y: 'value',
            color: { literal: 'steelblue' },
            scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
          },
        },
      }}
    />
  ),
});

export const ScatterPlot = meta.story({
  name: 'Scatter plot',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          dot: {
            from: { '@expr/data_table': generateScatterData() },
            x: 'x',
            y: 'y',
            color: 'group',
            size: 'size',
            opacity: 0.7,
          },
        },
      }}
    />
  ),
});

export const StackedArea = meta.story({
  name: 'Stacked area',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          area_y: {
            from: { '@expr/data_table': generateStackedAreaData() },
            x: 'timestamp',
            y: 'count',
            z: 'level',
            color: 'level',
            fill_opacity: 0.6,
            scales: {
              x: { type: 'utc', label: 'Time' },
              y: { label: 'Events' },
              color: { scheme: 'observable10' },
            },
          },
        },
      }}
    />
  ),
});

export const MultipleMarks = meta.story({
  name: 'Multiple marks',
  render: () => {
    const data = generateTimeSeries(80, 150, 40);
    return (
      <ElementStory
        block={{
          '@block/plot': {
            multi: {
              from: { '@expr/data_table': data },
              scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Response time (ms)' } },
              marks: [
                {
                  area_y: {
                    x: 'timestamp',
                    y: 'value',
                    color: { literal: 'steelblue' },
                    fill_opacity: 0.15,
                  },
                },
                {
                  line_y: {
                    x: 'timestamp',
                    y: 'value',
                    color: { literal: 'steelblue' },
                    stroke_width: 1.5,
                  },
                },
              ],
            },
          },
        }}
      />
    );
  },
});

export const HorizontalBars = meta.story({
  name: 'Horizontal bars',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateAvgServiceLatency() },
            x: 'avgLatency',
            y: 'service',
            color: 'service',
            scales: {
              x: { label: 'Avg latency (ms)' },
              color: { scheme: 'tableau10' },
            },
          },
        },
      }}
    />
  ),
});

/** Top endpoints by request count — long names, and a tail too short to hold one. */
const TOP_ENDPOINTS = [
  { endpoint: 'POST /api/v2/checkout/session', requests: 48200 },
  { endpoint: 'GET /api/v2/catalog/items', requests: 31400 },
  { endpoint: 'GET /healthz', requests: 12700 },
  { endpoint: 'POST /api/v2/auth/token', requests: 4100 },
  { endpoint: 'DELETE /api/v2/cart', requests: 900 },
];

/**
 * Cost per model, split by token kind — the compact stacked `bar_x` a
 * third-width outlier panel draws, where there is no axis at all to read a value
 * from and the bars are a few pixels tall.
 */
const COST_BY_MODEL = [
  { model: 'opus', kind: 'input', cost: 12 },
  { model: 'opus', kind: 'output', cost: 30 },
  { model: 'sonnet', kind: 'input', cost: 4 },
  { model: 'sonnet', kind: 'output', cost: 6 },
  { model: 'haiku', kind: 'input', cost: 1 },
  { model: 'haiku', kind: 'output', cost: 2 },
];

const compactCostBars: Block = {
  '@block/plot': {
    bar_x: {
      from: { '@expr/data_table': COST_BY_MODEL },
      x: 'cost',
      y: 'model',
      color: 'kind',
      compact: true,
      scales: {
        x: { format: { currency: 'USD' } },
        y: { domain: ['opus', 'sonnet', 'haiku'] },
      },
    },
  },
};

export const CompactBars = meta.story({
  name: 'Compact bars (hover to read)',
  render: () => <ElementStory block={compactCostBars} />,
});

export const CompactBarsTooltip = meta.story({
  name: 'interaction: hovering a bar reads out its band',
  render: () => <ElementStory block={compactCostBars} />,
  play: async ({ canvasElement }) => {
    // The widest painted bar is `opus`'s output segment — hover its centre the
    // way a pointer would, through whatever element is actually on top there.
    const bar = await waitFor(
      () => {
        const rects = [...canvasElement.querySelectorAll('svg rect')]
          .map((rect) => rect.getBoundingClientRect())
          .filter((box) => box.width > 1 && box.height > 0)
          .sort((a, b) => b.width - a.width);
        expect(rects.length).toBeGreaterThan(0);
        return rects[0];
      },
      { timeout: 10_000 },
    );

    const clientX = bar.left + bar.width / 2;
    const clientY = bar.top + bar.height / 2;
    const target = canvasElement.ownerDocument.elementFromPoint(clientX, clientY);
    expect(target).not.toBeNull();
    fireEvent.pointerMove(target!, { clientX, clientY });

    const body = within(canvasElement.ownerDocument.body);
    await waitFor(() => {
      // The band, every segment of its stack, and the band's total — through the
      // value axis's own currency format.
      expect(body.getByText('opus')).toBeInTheDocument();
      expect(body.getByText('input')).toBeInTheDocument();
      expect(body.getByText('output')).toBeInTheDocument();
      expect(body.getByText(/^Total /)).toBeInTheDocument();
    });
  },
});

export const BandLabels = meta.story({
  name: 'Band labels on the bars',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': TOP_ENDPOINTS },
            x: 'requests',
            y: 'endpoint',
            color: 'endpoint',
            scales: {
              x: { label: 'Requests' },
              // The bars carry the band's labels, so no y axis is drawn.
              y: { axis: 'bars', domain: TOP_ENDPOINTS.map((row) => row.endpoint) },
              color: { legend: false },
            },
          },
        },
      }}
    />
  ),
});

export const BandLabelsStacked = meta.story({
  name: 'Band labels on stacked bars',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateRegionServiceCounts() },
            x: 'requests',
            y: 'region',
            color: 'service',
            // One label per band, at the end of the stack — and asked to sit on
            // the bar, where it is inked against the outermost segment.
            scales: {
              x: { label: 'Requests' },
              y: { axis: { bars: 'prefer_inside' } },
            },
          },
        },
      }}
    />
  ),
});

export const BandLabelsGrouped = meta.story({
  name: 'Band labels on grouped bars (bar_x + fy)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateRegionServiceCounts() },
            fy: 'region',
            y: 'service',
            x: 'requests',
            color: 'service',
            // The inner band repeats per group, so it is usually hidden and the
            // legend names the series; on the bars it names them in place.
            scales: { x: { label: 'Requests' }, y: { axis: 'bars' }, color: { legend: false } },
          },
        },
      }}
    />
  ),
});

export const BandLabelsSmallMultiples = meta.story({
  name: 'Band labels on small multiples (bar_x + fx)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateRegionServiceCounts(['us-east', 'eu-west']) },
            fx: 'region',
            y: 'service',
            x: 'requests',
            color: 'service',
            scales: { x: { label: 'Requests' }, y: { axis: 'bars' }, color: { legend: false } },
          },
        },
      }}
    />
  ),
});

export const LogScale = meta.story({
  name: 'Log scale',
  render: () => {
    const data = Array.from({ length: 100 }, (_, i) => ({
      x: i + 1,
      y: Math.pow(10, Math.random() * 4),
    }));
    return (
      <ElementStory
        block={{
          '@block/plot': {
            dot: {
              from: { '@expr/data_table': data },
              x: 'x',
              y: 'y',
              color: { literal: 'steelblue' },
              size: 3,
              scales: { y: { type: 'log', label: 'Value (log scale)' } },
            },
          },
        }}
      />
    );
  },
});

export const SingleMarkShorthand = meta.story({
  name: 'Single mark shorthand',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          dot: {
            from: { '@expr/data_table': generateScatterData() },
            x: 'x',
            y: 'y',
            color: 'group',
          },
        },
      }}
    />
  ),
});

export const Compact = meta.story({
  name: 'Compact (sparkline)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': generateTimeSeries(120, 200, 50) },
            x: 'timestamp',
            y: 'value',
            color: { literal: 'steelblue' },
            compact: true,
          },
        },
      }}
    />
  ),
});

export const EmptyMarks = meta.story({
  name: 'Empty marks',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': { multi: { marks: [] } },
      }}
    />
  ),
});

export const QueryData = meta.story({
  name: 'Query data',
  render: () => {
    const now = Date.now();
    const mockTable = Table.fromArrays({
      _ts: Array.from({ length: 100 }, (_, i) => now - (100 - i) * 60_000),
      latency: Array.from(
        { length: 100 },
        (_, i) => 150 + Math.sin(i / 8) * 60 + Math.random() * 30,
      ),
    });
    return (
      <ElementStory
        frameRuntime={createMockFrameRuntime({
          view: MOCK_VIEW,
          engine: { query: async () => mockTable },
        })}
        block={{
          '@block/plot': {
            line_y: {
              from: { '@expr/query': 'SELECT _ts, avg(Duration) AS latency FROM spans' },
              x: '_ts',
              y: 'latency',
              color: { literal: 'steelblue' },
              scales: { y: { label: 'Latency (ms)' } },
            },
          },
        }}
      />
    );
  },
});

export const PerMarkData = meta.story({
  name: 'Per-mark data override',
  render: () => {
    const p50 = generateTimeSeries(80, 120, 30);
    const p99 = generateTimeSeries(80, 300, 80);
    return (
      <ElementStory
        block={{
          '@block/plot': {
            multi: {
              scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
              marks: [
                {
                  line_y: {
                    from: { '@expr/data_table': p50 },
                    x: 'timestamp',
                    y: 'value',
                    stroke_width: 1.5,
                    label: 'p50',
                  },
                },
                {
                  dot: {
                    from: { '@expr/data_table': p99 },
                    x: 'timestamp',
                    y: 'value',
                    size: 2,
                    opacity: 0.5,
                    label: 'p99',
                  },
                },
              ],
            },
          },
        }}
      />
    );
  },
});

export const StackedBar100 = meta.story({
  name: '100% stacked bar (status by service)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateServiceStatusPercentages() },
            x: 'pct',
            y: 'service',
            color: 'status',
            z: 'status',
            scales: {
              x: { label: '% of requests' },
              color: { domain: ['2xx', '3xx', '4xx', '5xx'], scheme: 'tableau10' },
            },
          },
        },
      }}
    />
  ),
});

/**
 * The facet matrix. Whichever facet channel lands on the mark's own domain axis
 * groups its bars (`fx` for `bar_y`, `fy` for `bar_x`) — the inner band abuts
 * and the colour legend names the series, so the inner axis is hidden as noise.
 * The other channel breaks the chart into small multiples, where each subplot is
 * a whole bar chart. Every scale but the facet band is shared, so the subplots
 * stay comparable either way.
 */
export const GroupedBars = meta.story({
  name: 'Grouped bars (bar_y + fx)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_y: {
            from: { '@expr/data_table': generateRegionServiceCounts() },
            fx: 'region',
            x: 'service',
            y: 'requests',
            color: 'service',
            scales: { x: { axis: false }, y: { label: 'Requests' } },
          },
        },
      }}
    />
  ),
});

export const GroupedBarsHorizontal = meta.story({
  name: 'Grouped bars, horizontal (bar_x + fy)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateRegionServiceCounts() },
            fy: 'region',
            y: 'service',
            x: 'requests',
            color: 'service',
            scales: { y: { axis: false }, x: { label: 'Requests' } },
          },
        },
      }}
    />
  ),
});

export const SmallMultipleBars = meta.story({
  name: 'Small multiples (bar_y + fy)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_y: {
            // Faceting away from the domain axis stacks whole charts, so fewer
            // regions — each row carries its own value axis.
            from: { '@expr/data_table': generateRegionServiceCounts(['us-east', 'eu-west']) },
            fy: 'region',
            x: 'service',
            y: 'requests',
            color: 'service',
            scales: { y: { label: 'Requests' } },
          },
        },
      }}
    />
  ),
});

export const SmallMultipleBarsHorizontal = meta.story({
  name: 'Small multiples, horizontal (bar_x + fx)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_x: {
            from: { '@expr/data_table': generateRegionServiceCounts(['us-east', 'eu-west']) },
            fx: 'region',
            y: 'service',
            x: 'requests',
            color: 'service',
            scales: { x: { label: 'Requests' } },
          },
        },
      }}
    />
  ),
});

export const FacetGrid = meta.story({
  name: 'Facet grid (bar_y + fx + fy)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_y: {
            from: { '@expr/data_table': generateEnvRegionServiceCounts() },
            fx: 'region',
            fy: 'env',
            x: 'service',
            y: 'requests',
            color: 'service',
            scales: { x: { axis: false }, y: { label: 'Requests' } },
          },
        },
      }}
    />
  ),
});

export const SparseSeriesRaw = meta.story({
  name: 'Sparse series (raw — dot mark, no auto-densify)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          dot: {
            from: { '@expr/data_table': generateSparseSeries() },
            x: TIME_BUCKET,
            y: 'value',
            color: 'series',
            scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Value' } },
          },
        },
      }}
    />
  ),
});

export const SparseSeriesDensified = meta.story({
  name: 'Sparse series (lineY — auto-densified by the reducer)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': generateSparseSeries() },
            x: TIME_BUCKET,
            y: 'value',
            color: 'series',
            z: 'series',
            scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Value' } },
          },
        },
      }}
    />
  ),
});

export const LatencyHeatmap = meta.story({
  name: 'Latency heatmap (cell)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          cell: {
            from: { '@expr/data_table': generateLatencyHeatmap() },
            x: 'ts',
            y: 'latency',
            color: 'count',
            scales: {
              x: { label: 'Time' },
              y: {
                label: 'Latency (lower edge)',
                domain: [1, 3, 10, 30, 100, 300, 1000, 3000, 10000],
                format: 'duration',
              },
              color: { scheme: 'turbo' },
            },
          },
        },
      }}
    />
  ),
});

/**
 * The `calendar` mark's `day` grid: a punch card of weekday columns × hour rows.
 * `{ x: 'dow', y: 'hour', color, interval: 'day' }` slots in as-is and the mark
 * supplies weekday `day`-format x labels, data-derived quantile colour, a px
 * gutter, and no forced aspect (so it fills the container with balanced cells).
 */
export const CalendarHeatmap = meta.story({
  name: 'Calendar mark (weekday × hour punch card)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          calendar: {
            from: { '@expr/data_table': generateCalendarHeatmap() },
            x: 'dow',
            y: 'hour',
            color: 'errors',
            interval: 'day',
            scales: { y: { label: 'Hour' } },
          },
        },
      }}
    />
  ),
});

/**
 * The same punch card at a coarser grain: hours bucketed into 4-hour blocks
 * (`0, 4, 8, …`), six rows instead of 24. The query pre-buckets the `hour`
 * column; the mark slots it in unchanged.
 */
export const CalendarHeatmap4h = meta.story({
  name: 'Calendar mark (weekday × 4h blocks)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          calendar: {
            from: { '@expr/data_table': generateWeekday4h() },
            x: 'dow',
            y: 'hour',
            color: 'requests',
            interval: 'day',
            scales: { y: { label: 'Hour' } },
          },
        },
      }}
    />
  ),
});

export const SparseHeatmapDensified = meta.story({
  name: 'Sparse heatmap (auto-densified, missing cells blank)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          cell: {
            from: { '@expr/data_table': generateSparseHeatmap() },
            x: 'x',
            y: 'y',
            color: 'v',
            scales: {
              x: { domain: ['A', 'B', 'C', 'D'] },
              y: { domain: ['1', '2', '3', '4'] },
              color: { scheme: 'blues' },
            },
          },
        },
      }}
    />
  ),
});

/**
 * The `calendar` mark: `{ from, x, y, color }` slotted in as-is. It expands to a
 * `cell` heatmap and supplies the GitHub-contribution defaults — a gutter,
 * rounded corners, weekday `day`-format labels, and a quantile colour scale
 * derived from the data. `aspect_ratio: 1` squares the cells (calendars fill
 * their container otherwise).
 */
export const CalendarMark = meta.story({
  name: 'Calendar mark (contribution year)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          calendar: {
            from: { '@expr/data_table': generateContributionYear() },
            x: 'week',
            y: 'dow',
            color: 'count',
            interval: 'week',
            aspect_ratio: 1,
          },
        },
      }}
    />
  ),
});

/**
 * The calendar in a fixed-height `@block/grid` cell — a likely dashboard home. A
 * wide calendar is naturally short, so `aspect_ratio: 1` (square cells) centres
 * (letterboxes) it in the taller cell rather than stretching or scrolling.
 */
export const CalendarInGrid = meta.story({
  name: 'Calendar mark (centered in a grid cell)',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          row_height: '25r',
          items: [
            {
              cols: 12,
              rows: 4, // ~400px cell, taller than the calendar
              '@block/plot': {
                calendar: {
                  from: { '@expr/data_table': generateContributionYear() },
                  x: 'week',
                  y: 'dow',
                  color: 'count',
                  interval: 'week',
                  aspect_ratio: 1,
                },
              },
            },
          ],
        },
      }}
    />
  ),
});

export const OutlierDetection = meta.story({
  name: 'Outlier detection (rect heatmap + threshold)',
  render: () => {
    const data = generateOutlierData();
    return (
      <ElementStory
        block={{
          '@block/plot': {
            multi: {
              scales: {
                x: { type: 'utc', label: 'Time' },
                y: { label: 'Duration (ms)' },
                color: { domain: ['ok', 'error', 'unset'] },
              },
              marks: [
                {
                  rect: {
                    from: { '@expr/data_table': data },
                    x1: 'x1',
                    x2: 'x2',
                    y1: 'y1',
                    y2: 'y2',
                    color: 'status',
                    opacity: 'count',
                  },
                },
                {
                  rule_y: {
                    from: { '@expr/data_table': [{ y: 500 }] },
                    y: 'y',
                    color: { literal: 'red' },
                    stroke_width: 1.5,
                    stroke_dasharray: '6 3',
                  },
                },
              ],
            },
          },
        }}
      />
    );
  },
});

export const ManySeriesOverflow = meta.story({
  name: 'Many series (legend overflow)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          line_y: {
            from: { '@expr/data_table': generateManySeries(16) },
            x: 'timestamp',
            y: 'value',
            color: 'service',
            z: 'service',
            scales: {
              x: { type: 'utc', label: 'Time' },
              y: { label: 'Value' },
              color: { scheme: 'observable10' },
            },
          },
        },
      }}
    />
  ),
});

export const LegendPlacement = meta.story({
  name: 'Legend placement (right)',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          area_y: {
            from: { '@expr/data_table': generateStackedAreaData() },
            x: 'timestamp',
            y: 'count',
            z: 'level',
            color: 'level',
            fill_opacity: 0.6,
            scales: {
              x: { type: 'utc', label: 'Time' },
              y: { label: 'Events' },
              color: { scheme: 'observable10', legend: { position: 'right' } },
            },
          },
        },
      }}
    />
  ),
});

/** Stable block factory for the transition harness — the query carries the refetch nonce. */
function plotTransitionBlock(query: string): Block {
  return {
    '@block/plot': {
      line_y: {
        from: { '@expr/query': query },
        x: '_ts',
        y: 'latency',
        color: { literal: 'steelblue' },
        scales: { y: { label: 'Latency (ms)' } },
      },
    },
  };
}

function plotTransitionTable(variant: 'data' | 'empty'): Table {
  if (variant === 'empty') {
    return Table.fromArrays({ _ts: [], latency: [] });
  }
  const now = Date.now();
  return Table.fromArrays({
    _ts: Array.from({ length: 60 }, (_, i) => now - (60 - i) * 60_000),
    latency: Array.from({ length: 60 }, (_, i) => 150 + Math.sin(i / 6) * 50 + Math.random() * 20),
  });
}

export const Transitions = meta.story({
  name: 'Transitions (loading → resolved → refetch → error)',
  render: () => (
    <TransitionHarness
      frameId="plot-transitions"
      makeBlock={plotTransitionBlock}
      makeTable={plotTransitionTable}
    />
  ),
  play: async ({ canvasElement, step }) => {
    const canvas = within(canvasElement);
    await step('first load shows a skeleton', async () => {
      await canvas.findByTestId('block-skeleton');
    });
    await step('resolves to a chart', async () => {
      await settleQuery(canvas, 'Resolve');
      await waitFor(() => expect(canvasElement.querySelector('svg')).toBeTruthy());
    });
    await step('refetch holds the chart under a loading overlay', async () => {
      await userEvent.click(canvas.getByRole('button', { name: 'Refetch' }));
      await canvas.findByTestId('block-loading-overlay');
      expect(canvasElement.querySelector('svg'), 'stale chart stays visible').toBeTruthy();
    });
    await step('refetch failure holds the chart under an error overlay', async () => {
      await settleQuery(canvas, 'Reject');
      await canvas.findByRole('alert');
      expect(canvasElement.querySelector('svg'), 'stale chart stays visible').toBeTruthy();
    });
  },
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  parameters: { layout: 'fullscreen' },
  render: () => (
    <HeightMatrix
      render={() => (
        <ElementStory
          block={{
            '@block/plot': {
              bar_y: {
                from: { '@expr/data_table': generateMonthlyRevenue() },
                x: 'month',
                y: 'revenue',
                color: { literal: 'steelblue' },
                scales: { y: { label: 'Revenue ($)' } },
              },
            },
          }}
        />
      )}
    />
  ),
});

export const FirstLoadError = meta.story({
  name: 'First-load error (no stale content to keep)',
  render: () => (
    <TransitionHarness
      frameId="plot-first-load-error"
      makeBlock={plotTransitionBlock}
      makeTable={plotTransitionTable}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('block-skeleton');
    await settleQuery(canvas, 'Reject');
    await canvas.findByTestId('block-error');
  },
});

/**
 * The legend's per-entry quick menu, which owns the series actions (the isolate
 * that used to be the entry's click). Filter / exclude are absent here: they need
 * both a `@block/filter_context` to write into and a series that resolves to a
 * view column, neither of which a bare inline-data story has.
 */
export const LegendQuickMenu = meta.story({
  name: 'Legend quick menu',
  render: () => (
    <ElementStory
      block={{
        '@block/plot': {
          bar_y: {
            from: {
              '@expr/data_table': [
                { service: 'api-gateway', latency: 182 },
                { service: 'database', latency: 22 },
                { service: 'worker', latency: 512 },
              ],
            },
            x: 'service',
            y: 'latency',
            color: 'service',
          },
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Clicking a legend entry opens its quick menu.
    await userEvent.click(await canvas.findByRole('button', { name: /worker/ }));

    const menu = within(document.body);
    // The menu fades in from opacity 0, so the first item is not visible when it mounts.
    const firstItem = await menu.findByText('Only show this');
    await waitFor(() => expect(firstItem).toBeVisible());
    await expect(menu.getByText('Hide this series')).toBeVisible();
    await expect(menu.getByText('Copy value')).toBeVisible();
  },
});
