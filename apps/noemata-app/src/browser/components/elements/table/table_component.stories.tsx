import { preview } from '@noemata/stories/.storybook/preview.ts';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Table } from '@noemata/table/table.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { TableColumn } from '@noemata/frames-schema/blocks/nodes/blocks/cell_column.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { StoryRouter } from '../testing/story_router.tsx';
import { settleQuery } from '../testing/settle_query.ts';
import { TransitionHarness } from '../testing/transition_harness.tsx';

/**
 * Paginated-story data. The default story frame runtime executes
 * locally-plannable queries (the `LIMIT/OFFSET` + `count()` + `ORDER BY`
 * the overflow-pagination wrap emits, over the inline table) in memory via
 * the real planner — so these render against the real wrap with no stand-in
 * engine, the same path the integration suite takes against chDB.
 */
const PAGINATED_ROWS = Array.from({ length: 47 }, (_, i) => ({
  key: `row-${i + 1}`,
  value: Math.round(Math.sin(i + 1) * 1000),
  status: i % 7 === 0 ? 'error' : 'ok',
}));

const PAGINATED_COMPACT_ROWS = Array.from({ length: 25 }, (_, i) => ({
  key: `row-${i + 1}`,
  value: i,
}));

const meta = preview.meta({
  title: '@element/table',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

export const Basic = meta.story({
  name: 'Basic',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182 },
              { service: 'database', region: 'us-east-1', latency: 22 },
              { service: 'worker', region: 'us-west-2', latency: 512 },
              { service: 'cache', region: 'eu-west-1', latency: 4 },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * Six filterable text columns in an 860px panel. No value exceeds its
 * column's 90th-percentile length, so `standard` fits under the short `Tier`
 * header without an ellipsis.
 */
export const NarrowColumns = meta.story({
  name: 'Narrow columns',
  render: () => (
    <div style={{ width: 860 }}>
      <ElementStory
        block={{
          '@block/table': {
            columns: [
              { title: 'Model', value: 'model' },
              { title: 'Tier', value: 'tier' },
              { title: 'Sign-in', value: 'signIn' },
              { title: 'Responses', value: 'responses', format: { number: { compact: true } } },
              { title: 'Estimated cost', value: 'cost', format: { currency: 'USD' } },
              { title: 'Unpriced', value: 'unpriced', format: { number: { compact: true } } },
            ],
            from: {
              '@expr/data_table': [
                {
                  model: 'gpt-5.3-codex',
                  tier: 'standard',
                  signIn: 'ChatGPT',
                  responses: 18_400,
                  cost: 412.5,
                  unpriced: 0,
                },
                {
                  model: 'gpt-5.3-codex',
                  tier: 'fast',
                  signIn: 'ChatGPT',
                  responses: 2_310,
                  cost: 96.12,
                  unpriced: 0,
                },
                {
                  model: 'gpt-5.1-codex-mini',
                  tier: 'standard',
                  signIn: 'API key',
                  responses: 940,
                  cost: 3.81,
                  unpriced: 12,
                },
              ],
            },
          },
        }}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await within(canvasElement).findAllByText('standard');
    // Each cell's paragraph is the element that clips with an ellipsis.
    const clipped = () =>
      [...canvasElement.querySelectorAll('[role="cell"] p')]
        .filter((text) => text.scrollWidth > text.clientWidth)
        .map((text) => text.textContent);
    await waitFor(() => expect(clipped()).toEqual([]));
  },
});

/**
 * Seven sortable columns in a 360px panel. The play function checks that
 * header labels stay within their cells when the columns shrink.
 */
export const NarrowHeaders = meta.story({
  name: 'Narrow headers',
  render: () => (
    <div style={{ width: 360 }}>
      <ElementStory
        block={{
          '@block/table': {
            columns: [
              { title: 'Container', value: 'container' },
              {
                title: 'Lifetime restarts',
                value: 'restarts',
                description: 'Restarts since the container was created.',
              },
              { title: 'CPU', value: 'cpu' },
              { title: 'CPU vs limit', value: 'cpuLimit', format: { percent: {} } },
              { title: 'Memory', value: 'memory', format: { bytes: {} } },
              { title: 'Memory vs limit', value: 'memoryLimit', format: { percent: {} } },
              { title: 'Hooks in batch', value: 'hooks' },
            ],
            sort: {},
            from: {
              '@expr/data_table': [
                {
                  container: 'checkout',
                  restarts: 3,
                  cpu: 0.12,
                  cpuLimit: 0.4,
                  memory: 412_000_000,
                  memoryLimit: 0.93,
                  hooks: 2,
                },
              ],
            },
          },
        }}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText('checkout');
    // Return labels whose boxes extend beyond their header cells.
    const overflowing = () =>
      [...canvasElement.querySelectorAll('[role="columnheader"]')].flatMap((header) => {
        const right = header.getBoundingClientRect().right;
        return [...header.querySelectorAll('p')]
          .filter((label) => label.getBoundingClientRect().right > right + 0.5)
          .map((label) => label.textContent);
      });
    await waitFor(() => expect(overflowing()).toEqual([]));
  },
});

export const ProgressColumn = meta.story({
  name: 'Progress column',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          compact: true,
          columns: [
            { title: 'Table', value: 'name' },
            {
              title: 'On disk',
              '@block/progress': {
                size: 'sm',
                value: { '@expr/get': 'share' },
                append: { '@expr/get': 'label' },
              },
            },
            { title: 'Rows', value: 'rows', format: 'number' },
          ],
          from: {
            '@expr/data_table': [
              { name: 'otel_metrics_sum', share: 1, label: '15.13 GiB', rows: 550000000 },
              { name: 'otel_traces', share: 0.57, label: '8.68 GiB', rows: 144740000 },
              { name: 'otel_logs', share: 0.05, label: '648.08 MiB', rows: 22990000 },
              { name: 'noemata_demo_rollup', share: 0.002, label: '875.00 B', rows: 74220 },
            ],
          },
        },
      }}
    />
  ),
});

export const FormattedColumns = meta.story({
  name: 'Formatted columns',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'name' },
            {
              title: 'Latency',
              value: 'latency',
              format: { duration: { input: 'milliseconds' } },
            },
            { title: 'Error rate', value: 'errorRate', format: 'percent' },
          ],
          from: {
            '@expr/data_table': [
              { name: 'api-gateway', latency: 182, errorRate: 0.0018 },
              { name: 'database', latency: 22, errorRate: 0 },
              { name: 'worker', latency: 512, errorRate: 0.026 },
            ],
          },
        },
      }}
    />
  ),
});

export const CustomBlockColumns = meta.story({
  name: 'Custom block columns',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'name' },
            {
              title: 'Status',
              block: {
                '@block/badge': {
                  title: { '@expr/get': 'status' },
                  color: { '@expr/get': 'statusColor' },
                },
              },
            },
          ],
          from: {
            '@expr/data_table': [
              { name: 'api-gateway', status: 'Healthy', statusColor: 'success' },
              { name: 'database', status: 'Degraded', statusColor: 'warning' },
              { name: 'worker', status: 'Down', statusColor: 'error' },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * Spark-cell data: one flat `(sid, t, v)` series table for every row, nested
 * by the join key inside the `defer` entry (see the README's "Per-row
 * sub-tables"). `search` has no series rows, so its cells render blank —
 * the unmatched-join case.
 */
const SPARK_SERVICES = [
  { sid: 'api', name: 'api-gateway', p95: 182 },
  { sid: 'db', name: 'database', p95: 22 },
  { sid: 'worker', name: 'worker', p95: 512 },
  { sid: 'search', name: 'search', p95: 44 },
];

const SPARK_SERIES = SPARK_SERVICES.filter(({ sid }) => sid !== 'search').flatMap(({ sid }, s) =>
  Array.from({ length: 24 }, (_, t) => ({
    sid,
    t,
    v: Math.round(600 + Math.sin((t + s * 5) / 2.5) * 400 + ((t * 37 + s * 11) % 90)),
  })),
);

function sparkCell(title: string, mark: 'bar_y' | 'cell'): TableColumn {
  return {
    title,
    block: {
      '@block/plot':
        mark === 'bar_y'
          ? {
              bar_y: {
                compact: true,
                chrome: false,
                content_width: '40c',
                from: 'series',
                x: 't',
                y: 'v',
              },
            }
          : {
              cell: {
                compact: true,
                chrome: false,
                content_width: '40c',
                from: 'series',
                x: 't',
                color: 'v',
                scales: { color: { scheme: 'blues' } },
              },
            },
    },
  };
}

export const SparkCells = meta.story({
  name: 'Spark cells (nested defer)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'name' },
            { title: 'p95 (ms)', value: 'p95' },
            sparkCell('Trend', 'bar_y'),
            sparkCell('Heat', 'cell'),
          ],
          from: { '@expr/data_table': SPARK_SERVICES },
          defer: {
            activity: {
              from: {
                '@expr/nest': [{ '@expr/data_table': SPARK_SERIES }, { by: 'sid', into: 'series' }],
              },
              on: 'sid',
            },
          },
        },
      }}
    />
  ),
});

export const Empty = meta.story({
  name: 'Empty table',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Value', value: 'value' },
          ],
          from: { '@expr/data_table': [] },
        },
      }}
    />
  ),
});

export const ManyRows = meta.story({
  name: 'Many rows',
  render: () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      key: `row-${i + 1}`,
      value: Math.round(Math.sin(i + 1) * 1000),
      status: i % 5 === 0 ? 'error' : 'ok',
    }));
    return (
      <ElementStory
        block={{
          '@block/table': {
            columns: [
              { title: 'Key', value: 'key' },
              { title: 'Value', value: 'value' },
              { title: 'Status', value: 'status' },
            ],
            from: { '@expr/data_table': rows },
          },
        }}
      />
    );
  },
});

export const ManyColumns = meta.story({
  name: 'Many columns',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Timestamp', value: 'ts' },
            { title: 'Service', value: 'service' },
            { title: 'Route', value: 'route' },
            { title: 'Method', value: 'method' },
            { title: 'Status', value: 'status' },
            { title: 'Latency', value: 'latency' },
            { title: 'Requests', value: 'requests' },
            { title: 'Error rate', value: 'errorRate' },
          ],
          from: {
            '@expr/data_table': [
              {
                ts: '2026-02-11 12:00:00',
                service: 'api-gateway',
                route: '/v1/search',
                method: 'GET',
                status: '200',
                latency: '182ms',
                requests: '14,532',
                errorRate: '0.18%',
              },
              {
                ts: '2026-02-11 12:05:00',
                service: 'api-gateway',
                route: '/v1/search',
                method: 'GET',
                status: '500',
                latency: '512ms',
                requests: '12,104',
                errorRate: '2.6%',
              },
            ],
          },
        },
      }}
    />
  ),
});

export const StringShorthandColumns = meta.story({
  name: 'String shorthand columns',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: ['service', 'region', 'latency'],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182 },
              { service: 'database', region: 'us-east-1', latency: 22 },
            ],
          },
        },
      }}
    />
  ),
});

export const TemplateColumns = meta.story({
  name: 'Template columns',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'name' },
            { title: 'Summary', template: '{{name}} in {{region}} ({{latency}}ms)' },
          ],
          from: {
            '@expr/data_table': [
              { name: 'api-gateway', region: 'us-east-1', latency: 182 },
              { name: 'database', region: 'us-east-1', latency: 22 },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * A column whose `subtitle` reads a second column from the row — the table
 * leaves `row_height` at `'auto'`, which picks `'1.5'` because a column carries
 * a subtitle. Each cell renders a value on the top line and the subtitle
 * beneath it in a smaller, muted style.
 */
export const DescriptionColumnsAuto = meta.story({
  name: 'Column subtitle (auto → 1.5)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'name', subtitle: 'owner' },
            { title: 'Region', value: 'region', subtitle: 'zone' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              {
                name: 'api-gateway',
                owner: 'Platform team',
                region: 'us-east-1',
                zone: 'us-east-1a',
                latency: 182,
              },
              {
                name: 'database',
                owner: 'Data team',
                region: 'us-east-1',
                zone: 'us-east-1c',
                latency: 22,
              },
              {
                name: 'worker',
                owner: 'Platform team',
                region: 'us-west-2',
                zone: 'us-west-2b',
                latency: 512,
              },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * The subtitle is a SQL expression the table computes per row — here a
 * label derived from another column.
 */
export const DescriptionExpressionColumn = meta.story({
  name: 'Column subtitle (computed)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            {
              title: 'Service',
              value: 'name',
              subtitle: "if(latency > 100, 'slow', 'fast')",
            },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              { name: 'api-gateway', owner: 'Platform team', region: 'us-east-1', latency: 182 },
              { name: 'database', owner: 'Data team', region: 'us-east-1', latency: 22 },
              { name: 'worker', owner: 'Platform team', region: 'us-west-2', latency: 512 },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * Explicit `row_height: '1.5'` bumps every row's height even though no column
 * carries a `subtitle`.
 */
export const RowHeightForced = meta.story({
  name: 'Row height: forced 1.5 (no subtitle)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          row_height: '1.5',
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182 },
              { service: 'database', region: 'us-east-1', latency: 22 },
              { service: 'worker', region: 'us-west-2', latency: 512 },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * Explicit `row_height: '1'` keeps the single-line layout even though a column
 * carries a `subtitle`. The subtitle does not render.
 */
export const RowHeightForcedOne = meta.story({
  name: 'Row height: forced 1 (subtitle suppressed)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          row_height: '1',
          columns: [
            { title: 'Service', value: 'name', subtitle: 'owner' },
            { title: 'Region', value: 'region' },
          ],
          from: {
            '@expr/data_table': [
              { name: 'api-gateway', owner: 'Platform team', region: 'us-east-1' },
              { name: 'database', owner: 'Data team', region: 'us-east-1' },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * Condensed density with `row_height: '1.5'`, so a subtitle-carrying log
 * stream fits two lines per row at the tighter density.
 */
export const DescriptionCondensed = meta.story({
  name: 'Column subtitle (condensed density)',
  render: () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      ts: `2026-02-11T12:${String(i % 60).padStart(2, '0')}:00Z`,
      service: ['api-gateway', 'database', 'worker', 'cache'][i % 4],
      message: `Request ${i + 1} handled with status 200`,
      trace_id: `abc-${(i + 1).toString(16).padStart(4, '0')}`,
    }));
    return (
      <ElementStory
        block={{
          '@block/table': {
            compact: true,
            columns: [
              { title: 'Timestamp', value: 'ts' },
              { title: 'Service', value: 'service', subtitle: 'trace_id' },
              { title: 'Message', value: 'message' },
            ],
            from: { '@expr/data_table': rows },
          },
        }}
      />
    );
  },
});

/**
 * Per-row cell tints — a literal `background_color` on the Kind column tints
 * every cell in that column with the tone, and an `@expr/case` on Latency turns
 * the numeric threshold into a red/orange/green cell.
 */
export const CellBackgroundColor = meta.story({
  name: 'Cell background color (per-row tone)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            {
              title: 'Kind',
              value: 'kind',
              background_color: {
                '@expr/case': {
                  lookup: {
                    from: { '@expr/get': 'kind' },
                    cases: { backend: 'info', 'metrics-only': 'muted' },
                    default: 'default',
                  },
                },
              },
            },
            {
              title: 'Latency (ms)',
              value: 'latency',
              background_color: {
                '@expr/case': {
                  lookup: {
                    from: { '@expr/get': 'severity' },
                    cases: { high: 'error', medium: 'warning', low: 'success' },
                    default: 'default',
                  },
                },
              },
            },
          ],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', kind: 'backend', latency: 182, severity: 'medium' },
              { service: 'database', kind: 'backend', latency: 22, severity: 'low' },
              { service: 'worker', kind: 'backend', latency: 512, severity: 'high' },
              { service: 'cache', kind: 'metrics-only', latency: 4, severity: 'low' },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * `@expr/color` reads a source table and appends a tone column derived from
 * one of its values. Chain it in `@expr/pipeline` (once per column you want)
 * to add background-color slots on top of a query result, then bind each
 * appended column via `@expr/get` on the corresponding cell prop. Every
 * source column passes through unchanged.
 */
export const CellBackgroundColorViaPalette = meta.story({
  name: 'Cell background color (via @expr/color palette)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Outcome', value: 'Outcome', background_color: { '@expr/get': 'outcome_bg' } },
            {
              title: 'Status class',
              value: 'Status',
              background_color: { '@expr/get': 'status_bg' },
            },
          ],
          from: {
            '@expr/pipeline': [
              {
                '@expr/data_table': [
                  { service: 'api-gateway', Outcome: 'Ok', Status: '2xx' },
                  { service: 'database', Outcome: 'Ok', Status: '2xx' },
                  { service: 'worker', Outcome: 'Error', Status: '5xx' },
                  { service: 'cache', Outcome: 'Unset', Status: '3xx' },
                ],
              },
              {
                '@expr/color': {
                  value: 'Outcome',
                  color: { palette: 'outcome' },
                  as: 'outcome_bg',
                },
              },
              {
                '@expr/color': {
                  value: 'Status',
                  color: { palette: 'http_status' },
                  as: 'status_bg',
                },
              },
            ],
          },
        },
      }}
    />
  ),
});

/**
 * Row-level `background_color` on `@block/table`. A SQL expression whose
 * per-row value is a `BackgroundColor` tone name tints every cell in the row;
 * a column's own `background_color` (see the previous story) overrides the
 * row for that cell.
 */
export const RowBackgroundColor = meta.story({
  name: 'Row background color (via block-level SQL)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Outcome', value: 'Outcome' },
            { title: 'Status', value: 'Status' },
          ],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', Outcome: 'Ok', Status: '2xx' },
              { service: 'database', Outcome: 'Ok', Status: '2xx' },
              { service: 'worker', Outcome: 'Error', Status: '5xx' },
              { service: 'cache', Outcome: 'Unset', Status: '3xx' },
            ],
          },
          background_color:
            "multiIf(Outcome = 'Ok', 'success', Outcome = 'Error', 'error', Outcome = 'Unset', 'muted', 'default')",
        },
      }}
    />
  ),
});

export const Comfortable = meta.story({
  name: 'Density: comfortable (default)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182 },
              { service: 'database', region: 'us-east-1', latency: 22 },
              { service: 'worker', region: 'us-west-2', latency: 512 },
            ],
          },
        },
      }}
    />
  ),
});

export const Condensed = meta.story({
  name: 'Density: condensed (log stream)',
  render: () => {
    const rows = Array.from({ length: 40 }, (_, i) => {
      const severity = i % 11 === 0 ? 'ERROR' : i % 5 === 0 ? 'WARN' : 'INFO';
      return {
        ts: `2026-02-11T12:${String(i % 60).padStart(2, '0')}:00Z`,
        service: ['api-gateway', 'database', 'worker', 'cache'][i % 4],
        severity,
        message: `Request ${i + 1} handled with status ${severity === 'ERROR' ? 500 : 200}`,
      };
    });
    return (
      <ElementStory
        block={{
          '@block/table': {
            compact: true,
            columns: [
              { title: 'Timestamp', value: 'ts' },
              { title: 'Service', value: 'service' },
              { title: 'Severity', value: 'severity' },
              { title: 'Message', value: 'message' },
            ],
            from: { '@expr/data_table': rows },
          },
        }}
      />
    );
  },
});

export const Paginated = meta.story({
  name: 'Overflow: pagination',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Key', value: 'key' },
            { title: 'Value', value: 'value' },
            { title: 'Status', value: 'status' },
          ],
          from: { '@expr/data_table': PAGINATED_ROWS },
          overflow: { pagination: { page_size: { '@expr/state': 10 } } },
        },
      }}
    />
  ),
});

export const PaginatedCompact = meta.story({
  name: 'Overflow: pagination (compact)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          compact: true,
          columns: [
            { title: 'Key', value: 'key' },
            { title: 'Value', value: 'value' },
          ],
          from: { '@expr/data_table': PAGINATED_COMPACT_ROWS },
          overflow: { pagination: { page_size: { '@expr/state': 5 } } },
        },
      }}
    />
  ),
});

export const Scrollable = meta.story({
  name: 'Overflow: scroll',
  render: () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      key: `row-${i + 1}`,
      value: Math.round(Math.sin(i + 1) * 1000),
      status: i % 7 === 0 ? 'error' : 'ok',
    }));
    return (
      <ElementStory
        block={{
          '@block/table': {
            compact: true,
            columns: [
              { title: 'Key', value: 'key' },
              { title: 'Value', value: 'value' },
              { title: 'Status', value: 'status' },
            ],
            from: { '@expr/data_table': rows },
            overflow: { scroll: {} },
          },
        }}
      />
    );
  },
});

export const Sorted = meta.story({
  name: 'Sort: seeded (value DESC) + pagination',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Key', value: 'key' },
            { title: 'Value', value: 'value' },
            { title: 'Status', value: 'status' },
          ],
          from: { '@expr/data_table': PAGINATED_ROWS },
          overflow: { pagination: { page_size: { '@expr/state': 10 } } },
          sort: {
            column: { '@expr/state': 'value' },
            direction: { '@expr/state': 'DESC' },
          },
        },
      }}
    />
  ),
});

export const Sortable = meta.story({
  name: 'Sort: interactive (click headers)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Key', value: 'key' },
            { title: 'Value', value: 'value' },
            { title: 'Status', value: 'status' },
          ],
          from: { '@expr/data_table': PAGINATED_ROWS },
          overflow: { pagination: { page_size: { '@expr/state': 10 } } },
          // No seed — headers start unsorted; clicking a header sorts it.
          sort: {},
        },
      }}
    />
  ),
});

export const RowClickDrawer = meta.story({
  name: 'Row click → drawer',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          compact: true,
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              {
                service: 'api-gateway',
                region: 'us-east-1',
                latency: 182,
                owner: 'platform',
                runbook: 'https://runbooks.example.com/api-gateway',
              },
              {
                service: 'database',
                region: 'us-east-1',
                latency: 22,
                owner: 'data',
                runbook: 'https://runbooks.example.com/db',
              },
              {
                service: 'worker',
                region: 'us-west-2',
                latency: 512,
                owner: 'platform',
                runbook: 'https://runbooks.example.com/worker',
              },
            ],
          },
          row_trigger: {
            click: {
              '@block/drawer': {
                title: { '@expr/handlebars': '{{service}} ({{region}})' },
                '@block/column': [
                  {
                    '@block/text': {
                      text: { '@expr/handlebars': 'Owner: {{owner}}' },
                    },
                  },
                  {
                    '@block/text': {
                      text: { '@expr/handlebars': 'Latency: {{latency}}ms' },
                    },
                  },
                  {
                    '@block/text': {
                      text: { '@expr/handlebars': 'Runbook: {{runbook}}' },
                      color: 'muted',
                    },
                  },
                ],
              },
            },
          },
        },
      }}
    />
  ),
});

export const RowLink = meta.story({
  name: 'Row link',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          compact: true,
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            // A cell-level link stays clickable above the row overlay — it
            // navigates to its own target rather than the row's.
            {
              title: 'Runbook',
              block: {
                '@block/link': {
                  route: {
                    route: 'runbooks/{ServiceName}',
                    params: { ServiceName: { '@expr/get_context': 'service' } },
                    text: 'Open',
                  },
                },
              },
            },
          ],
          from: {
            '@expr/data_table': [
              {
                service: 'api-gateway',
                region: 'us-east-1',
                runbook: 'https://runbooks.example.com/api-gateway',
              },
              {
                service: 'database',
                region: 'us-east-1',
                runbook: 'https://runbooks.example.com/db',
              },
              {
                service: 'worker',
                region: 'us-west-2',
                runbook: 'https://runbooks.example.com/worker',
              },
            ],
          },
          // The whole row is a real link to the service's frame — copy address,
          // open in a new tab, and keyboard focus all work natively. The target
          // and `label` resolve per row against that row's fields.
          row_trigger: {
            link: {
              route: {
                route: 'services/{ServiceName}',
                params: { ServiceName: { '@expr/get_context': 'service' } },
                label: { '@expr/handlebars': 'View {{service}}' },
              },
            },
          },
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // One row-overlay anchor per row (3), plus one cell-level "Open" link per
    // row (3) = 6 anchors total.
    const anchors = await canvas.findAllByRole('link');
    expect(anchors.length).toBe(6);
    // The row overlay carries the resolved per-row frame target.
    const rowAnchor = anchors.find((a) => a.getAttribute('href')?.includes('api-gateway'));
    expect(rowAnchor).toBeTruthy();
    expect(rowAnchor!.getAttribute('href')).toContain('services');
  },
});

export const RowPeek = meta.story({
  name: 'Row peek',
  // `@element/link` reads the ambient search params from the router.
  render: () => (
    <StoryRouter pathname="/@frames/services">
      <ElementStory
        block={{
          '@block/table': {
            compact: true,
            columns: [
              { title: 'Service', value: 'service' },
              { title: 'Region', value: 'region' },
            ],
            from: {
              '@expr/data_table': [
                { service: 'api-gateway', region: 'us-east-1', owner: 'platform' },
                { service: 'database', region: 'us-east-1', owner: 'data' },
                { service: 'worker', region: 'us-west-2', owner: 'platform' },
              ],
            },
            // Each row links to the service frame. An unmodified click or Enter
            // opens the drawer; modified activations follow the link.
            row_trigger: {
              peek: {
                click: {
                  '@block/drawer': {
                    title: { '@expr/handlebars': '{{service}} ({{region}})' },
                    '@block/text': { text: { '@expr/handlebars': 'Owner: {{owner}}' } },
                  },
                },
                link: {
                  route: {
                    route: 'services/{ServiceName}',
                    params: { ServiceName: { '@expr/get_context': 'service' } },
                    label: { '@expr/handlebars': 'View {{service}}' },
                  },
                },
              },
            },
          },
        }}
      />
    </StoryRouter>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const anchors = await canvas.findAllByRole('link');
    expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual([
      expect.stringContaining('api-gateway'),
      expect.stringContaining('database'),
      expect.stringContaining('worker'),
    ]);
    await userEvent.click(anchors[1]);
    // The drawer portals outside the canvas.
    const body = within(canvasElement.ownerDocument.body);
    expect(await body.findByText('Owner: data')).toBeTruthy();
  },
});

/** Stable block factory for the transition harness — the query carries the refetch nonce. */
function tableTransitionBlock(query: string): Block {
  return {
    '@block/table': {
      columns: [
        { title: 'Service', value: 'service' },
        { title: 'Requests', value: 'requests' },
      ],
      from: { '@expr/query': query },
      // Scroll keeps this loading-lifecycle demo on a single query (no
      // pagination count) so the harness drives one stale-first stream.
      overflow: { scroll: {} },
    },
  };
}

function tableTransitionTable(variant: 'data' | 'empty'): Table {
  if (variant === 'empty') {
    return Table.fromArrays({ service: [], requests: [] });
  }
  return Table.fromArrays({
    service: ['api-gateway', 'database', 'cache', 'auth', 'web'],
    requests: [1820, 940, 5120, 410, 2300],
  });
}

/**
 * Drives the full stale-first lifecycle. The play function asserts each step;
 * the buttons also let you explore the empty branch by hand.
 */
export const Transitions = meta.story({
  name: 'Transitions (loading → resolved → refetch → error)',
  render: () => (
    <TransitionHarness
      frameId="table-transitions"
      makeBlock={tableTransitionBlock}
      makeTable={tableTransitionTable}
      height="320px"
    />
  ),
  play: async ({ canvasElement, step }) => {
    const canvas = within(canvasElement);
    await step('first load shows a skeleton', async () => {
      await canvas.findByTestId('block-skeleton');
    });
    await step('resolves to rows', async () => {
      await settleQuery(canvas, 'Resolve');
      await canvas.findByText('api-gateway');
    });
    await step('refetch holds the rows under a loading overlay', async () => {
      await userEvent.click(canvas.getByRole('button', { name: 'Refetch' }));
      await canvas.findByTestId('block-loading-overlay');
      await expect(canvas.getByText('api-gateway')).toBeInTheDocument();
    });
    await step('refetch failure holds the rows under an error overlay', async () => {
      await settleQuery(canvas, 'Reject');
      await canvas.findByRole('alert');
      await expect(canvas.getByText('api-gateway')).toBeInTheDocument();
    });
  },
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  parameters: { layout: 'fullscreen' },
  render: () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
      service: ['api-gateway', 'database', 'worker', 'cache', 'auth'][i % 5],
      region: ['us-east-1', 'us-west-2', 'eu-west-1'][i % 3],
      latency: Math.round(20 + Math.abs(Math.sin(i)) * 500),
    }));
    return (
      <HeightMatrix
        render={() => (
          <ElementStory
            block={{
              '@block/table': {
                columns: [
                  { title: 'Service', value: 'service' },
                  { title: 'Region', value: 'region' },
                  { title: 'Latency (ms)', value: 'latency' },
                ],
                from: { '@expr/data_table': rows },
              },
            }}
          />
        )}
      />
    );
  },
});

export const FirstLoadError = meta.story({
  name: 'First-load error (no stale content to keep)',
  render: () => (
    <TransitionHarness
      frameId="table-first-load-error"
      makeBlock={tableTransitionBlock}
      makeTable={tableTransitionTable}
      height="320px"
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
 * Rows for the cell quick-menu stories: `service` is string-typed, so it is
 * filterable under the default (auto) policy. There is no `@block/filter_context`
 * here, so the menu's actions resolve table-local — which is also the scope a
 * grouped table's aggregate aliases get.
 */
const CELL_FILTER_ROWS = [
  { service: 'api-gateway', region: 'us-east-1', latency: 182 },
  { service: 'database', region: 'us-east-1', latency: 22 },
  { service: 'worker', region: 'us-west-2', latency: 512 },
];

const cellFilterBlock: Block = {
  '@block/table': {
    columns: [
      { title: 'Service', value: 'service' },
      { title: 'Region', value: 'region' },
      { title: 'Latency (ms)', value: 'latency' },
    ],
    from: { '@expr/data_table': CELL_FILTER_ROWS },
  },
};

export const CellFilterMenu = meta.story({
  name: 'Cell filter menu',
  render: () => <ElementStory block={cellFilterBlock} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The funnel is revealed on hover but always mounted, so it is reachable by
    // its accessible name without simulating the hover.
    await userEvent.click(await canvas.findByRole('button', { name: 'Filter actions for worker' }));

    // The menu is portaled out of the canvas.
    const menu = within(document.body);
    // The menu fades in from opacity 0, so the first item is not visible when it mounts.
    const firstItem = await menu.findByText('Filter to this value');
    await waitFor(() => expect(firstItem).toBeVisible());
    await expect(menu.getByText('Exclude this value')).toBeVisible();
    await expect(menu.getByText('Copy value')).toBeVisible();
  },
});

/**
 * A block cell that sizes itself against the cell — a progress bar — in a
 * column that also carries `column`, so it is filterable and its content shares
 * a row with the quick-menu trigger. The bar has no intrinsic width, so it only
 * survives if that shared row takes the cell's width rather than shrink-wrapping
 * its content.
 */
export const FilterableBlockCells = meta.story({
  name: 'Filterable block cells',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Process', value: 'name' },
            {
              title: 'CPU share',
              column: 'cpu',
              block: { '@block/progress': { value: { '@expr/get': 'cpu' } } },
            },
          ],
          from: {
            '@expr/data_table': [
              { name: 'claude', cpu: 0.42 },
              { name: 'chrome', cpu: 0.18 },
              { name: 'otelcol-contrib', cpu: 0.06 },
            ],
          },
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const bar = await canvas.findByRole('progressbar', { name: '42%' });
    expect(bar.getBoundingClientRect().width).toBeGreaterThan(0);
  },
});

// NOTE: there is deliberately no story (or headless test) that *applies* a
// filter. Applying one puts a WHERE on the table's query, which the in-memory
// planner's allowlist rejects — it plans projection / ORDER BY / LIMIT / OFFSET
// only — so the block re-queries, serves its stale rows, and the applied state
// never lands. The chip, the narrowed rows, and the flipped "Remove filter"
// label are therefore only reachable against a real engine, where they are
// verified by hand. Teaching the planner WHERE would unlock all three.

/**
 * Column controls: every header carries a hover menu (hide, move, choose
 * columns) and can be dragged to reorder; the column selector opens the
 * columns menu and counts the hidden columns. Without a panel title it sits
 * in a trailing header cell; `DisplayedColumnsInPanel` shows the header
 * placement. State is the block's private
 * `@expr/state`, so it lasts for the story's life.
 */
export const DisplayedColumns = meta.story({
  name: 'Displayed columns (controls)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
            { title: 'Owner', value: 'owner' },
          ],
          sort: {},
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182, owner: 'Platform' },
              { service: 'database', region: 'us-east-1', latency: 22, owner: 'Data' },
              { service: 'worker', region: 'us-west-2', latency: 512, owner: 'Platform' },
            ],
          },
        },
      }}
    />
  ),
});

/** A literal `displayed_columns` pins the columns and hands the element no controls. */
export const PinnedColumns = meta.story({
  name: 'Displayed columns (pinned)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          displayed_columns: ['latency', 'service'],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182 },
              { service: 'database', region: 'us-east-1', latency: 22 },
            ],
          },
        },
      }}
    />
  ),
});

/** With a panel title, the column selector moves into the panel header. */
export const DisplayedColumnsInPanel = meta.story({
  name: 'Displayed columns (panel header)',
  render: () => (
    <ElementStory
      block={{
        '@block/table': {
          title: 'Services',
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Region', value: 'region' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: {
            '@expr/data_table': [
              { service: 'api-gateway', region: 'us-east-1', latency: 182 },
              { service: 'database', region: 'us-east-1', latency: 22 },
            ],
          },
        },
      }}
    />
  ),
});
