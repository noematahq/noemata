import { useMemo, useState } from 'react';
import { Button, HStack, Stack } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { Table } from '@noemata/table/table.ts';
import { createMultiQueryRuntime } from './testing/controllable_query_runtime.ts';
import { ElementStory } from './testing/element_story.tsx';
import { pairedValue } from './testing/paired_table.ts';

/** How a data block's `from` is built — literal data inline, or a query the harness drives. */
type FromExpr = (
  marker: string,
  rows: ReadonlyArray<Record<string, unknown>>,
) => ExpressibleDataTable;

/**
 * A composed observability dashboard — KPI stats, time-series and bar plots, a
 * table, a service-map graph, and a treemap, laid out in panels on a grid. Lets
 * the block library be viewed together the way a real frame renders it.
 */
const meta = preview.meta({
  title: 'Dashboard',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

/** p50 / p99 latency over the last hour. */
function latencySeries() {
  const now = Date.now();
  return Array.from({ length: 60 }, (_, i) => ({
    ts: new Date(now - (60 - i) * 60_000).toISOString(),
    p50: Math.round(120 + Math.sin(i / 7) * 28 + Math.random() * 14),
    p99: Math.round(380 + Math.sin(i / 9) * 80 + Math.random() * 40),
  }));
}

/** Request volume per service. */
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

/** Busiest endpoints. */
function topEndpoints() {
  return [
    {
      endpoint: '/v1/search',
      service: 'search',
      requests: '14,532',
      p99: '182ms',
      errors: '0.18%',
    },
    {
      endpoint: '/v1/checkout',
      service: 'checkout',
      requests: '9,210',
      p99: '512ms',
      errors: '2.60%',
    },
    { endpoint: '/v1/login', service: 'auth', requests: '8,940', p99: '96ms', errors: '0.04%' },
    { endpoint: '/v1/cart', service: 'checkout', requests: '7,400', p99: '210ms', errors: '0.31%' },
    { endpoint: '/v1/catalog', service: 'api', requests: '6,120', p99: '88ms', errors: '0.02%' },
    { endpoint: '/v1/profile', service: 'api', requests: '4,030', p99: '134ms', errors: '0.11%' },
    {
      endpoint: '/v1/orders',
      service: 'checkout',
      requests: '3,880',
      p99: '288ms',
      errors: '0.44%',
    },
    { endpoint: '/v1/inventory', service: 'api', requests: '3,210', p99: '72ms', errors: '0.01%' },
    {
      endpoint: '/v1/recommend',
      service: 'search',
      requests: '2,640',
      p99: '156ms',
      errors: '0.09%',
    },
    { endpoint: '/v1/notify', service: 'gateway', requests: '1,920', p99: '64ms', errors: '0.03%' },
    {
      endpoint: '/v1/payments',
      service: 'checkout',
      requests: '1,510',
      p99: '420ms',
      errors: '1.20%',
    },
  ];
}

/** Service dependency edges (nodes are derived from source/target). */
function serviceEdges() {
  return [
    { source: 'gateway', target: 'auth' },
    { source: 'gateway', target: 'api' },
    { source: 'gateway', target: 'checkout' },
    { source: 'api', target: 'search' },
    { source: 'api', target: 'db' },
    { source: 'api', target: 'cache' },
    { source: 'checkout', target: 'api' },
    { source: 'checkout', target: 'payments' },
    { source: 'auth', target: 'db' },
    { source: 'search', target: 'cache' },
  ];
}

/** Pod CPU by namespace, for the treemap. */
function namespaceCpu() {
  const rows: Array<{ namespace: string; pod: string; cpu: number }> = [];
  for (const ns of ['platform', 'checkout', 'ingest', 'data']) {
    for (let i = 0; i < 5; i++) {
      rows.push({
        namespace: ns,
        pod: `${ns}-${String(i).padStart(2, '0')}`,
        cpu: Math.round(60 + Math.random() * 380),
      });
    }
  }
  return rows;
}

function dashboardBlock(fromExpr: FromExpr): Block {
  return {
    '@block/page': {
      title: 'Service health',
      '@block/grid': {
        cols: 12,
        items: [
          {
            cols: 3,
            rows: 2,
            '@block/stat': {
              title: 'Requests / s',
              from: pairedValue(14_200, 13_100),
              value: 'Value',
              format: { number: { compact: true } },
              label: 'vs 1h ago',
            },
          },
          {
            cols: 3,
            rows: 2,
            '@block/stat': {
              title: 'Error rate',
              from: pairedValue(0.03, 0.05),
              value: 'Value',
              format: 'percent',
              polarity: 'negative',
              label: 'vs 1h ago',
            },
          },
          {
            cols: 3,
            rows: 2,
            '@block/stat': {
              title: 'p99 latency',
              from: pairedValue(482, 511),
              value: 'Value',
              format: { duration: { input: 'milliseconds' } },
              polarity: 'negative',
              label: 'vs 1h ago',
            },
          },
          { cols: 3, rows: 2, '@block/stat': { title: 'Active services', value: 18 } },
          {
            cols: 6,
            rows: 6,
            '@block/panel': {
              title: 'Latency (p50 / p99)',
              '@block/plot': {
                multi: {
                  from: fromExpr('latency', latencySeries()),
                  scales: { x: { type: 'utc', label: 'Time' }, y: { label: 'Latency (ms)' } },
                  marks: [
                    { line_y: { x: 'ts', y: 'p99', color: { literal: 'tomato' } } },
                    { line_y: { x: 'ts', y: 'p50', color: { literal: 'steelblue' } } },
                  ],
                },
              },
            },
          },
          {
            cols: 6,
            rows: 6,
            '@block/panel': {
              title: 'Requests by service',
              '@block/plot': {
                bar_x: {
                  from: fromExpr('requests', requestsByService()),
                  x: 'requests',
                  y: 'service',
                  color: 'service',
                  scales: { x: { label: 'Requests' }, color: { scheme: 'tableau10' } },
                },
              },
            },
          },
          {
            cols: 6,
            rows: 8,
            '@block/panel': {
              title: 'Top endpoints',
              '@block/table': {
                columns: [
                  { title: 'Endpoint', value: 'endpoint' },
                  { title: 'Service', value: 'service' },
                  { title: 'Requests', value: 'requests' },
                  { title: 'p99', value: 'p99' },
                  { title: 'Errors', value: 'errors' },
                ],
                from: fromExpr('endpoints', topEndpoints()),
              },
            },
          },
          {
            cols: 6,
            rows: 8,
            '@block/panel': {
              title: 'Service map',
              '@block/graph': {
                from: fromExpr('edges', serviceEdges()),
                source: 'source',
                target: 'target',
                layout: { algorithm: 'layered', direction: 'LEFT' },
              },
            },
          },
          {
            cols: 12,
            rows: 6,
            '@block/panel': {
              title: 'CPU by namespace',
              '@block/treemap': {
                from: fromExpr('cpu', namespaceCpu()),
                group: ['namespace', 'pod'],
                value: 'cpu',
                scales: { value: { format: { number: { compact: true } } } },
              },
            },
          },
        ],
      },
    },
  };
}

export const ServiceHealth = meta.story({
  name: 'Service health',
  render: () => (
    <ElementStory block={dashboardBlock((_marker, rows) => ({ '@expr/data_table': rows }))} />
  ),
});

/** Maps each block's query (by the `FROM <marker>` it carries) to its dataset. */
function dashboardDataFor(sql: string): Table {
  if (sql.includes('latency')) return Table.fromDocuments(latencySeries());
  if (sql.includes('requests')) return Table.fromDocuments(requestsByService());
  if (sql.includes('endpoints')) return Table.fromDocuments(topEndpoints());
  if (sql.includes('edges')) return Table.fromDocuments(serviceEdges());
  if (sql.includes('cpu')) return Table.fromDocuments(namespaceCpu());
  return Table.fromDocuments([]);
}

/**
 * The same dashboard, every data block query-backed and driven through the
 * stale-first lifecycle by one runtime: Resolve settles every block at once,
 * Reject fails them, Refetch re-runs them (holding the prior render under a
 * loading overlay). The KPI stats are literal, so they stay put while the panels
 * transition.
 */
function DashboardTransitionHarness() {
  const [ctl] = useState(createMultiQueryRuntime);
  const [nonce, setNonce] = useState(0);
  const block = useMemo(
    () => dashboardBlock((marker) => ({ '@expr/query': `SELECT * FROM ${marker} -- ${nonce}` })),
    [nonce],
  );

  return (
    <Stack gap="sm" align="stretch" p="md">
      <HStack gap="xs">
        <Button size="xs" variant="secondary" onClick={() => ctl.resolveAll(dashboardDataFor)}>
          Resolve
        </Button>
        <Button
          size="xs"
          variant="secondary"
          onClick={() => ctl.rejectAll(new Error('Query failed: upstream timeout'))}
        >
          Reject
        </Button>
        <Button size="xs" variant="secondary" onClick={() => setNonce((n) => n + 1)}>
          Refetch
        </Button>
      </HStack>
      <ElementStory block={block} frameRuntime={ctl.runtime} frameId="dashboard-transitions" />
    </Stack>
  );
}

export const Transitions = meta.story({
  name: 'Transitions (drive the whole dashboard)',
  render: () => <DashboardTransitionHarness />,
});
