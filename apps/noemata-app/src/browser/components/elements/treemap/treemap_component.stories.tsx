import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Table } from '@noemata/table/table.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { settleQuery } from '../testing/settle_query.ts';
import { TransitionHarness } from '../testing/transition_harness.tsx';

const meta = preview.meta({
  title: '@element/treemap',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

function frame(children: React.ReactNode) {
  return (
    <Box w="100vw" h="100vh" p="lg">
      <Box
        w="100%"
        h="100%"
        display="flex"
        flexDirection="column"
        borderWidth="1px"
        borderColor="border"
        borderRadius="md"
      >
        {children}
      </Box>
    </Box>
  );
}

/** k8s pod CPU usage across namespaces. */
function generateK8sCpu() {
  const namespaces = [
    { name: 'platform', podCount: 12, baseCpu: 250 },
    { name: 'checkout', podCount: 18, baseCpu: 120 },
    { name: 'ingest', podCount: 8, baseCpu: 480 },
    { name: 'kube-system', podCount: 6, baseCpu: 30 },
  ];
  const rows: Array<{ namespace: string; pod: string; cpu: number }> = [];
  for (const ns of namespaces) {
    for (let i = 0; i < ns.podCount; i++) {
      rows.push({
        namespace: ns.name,
        pod: `${ns.name}-${String(i).padStart(2, '0')}`,
        cpu: Math.round(ns.baseCpu * (0.4 + Math.random())),
      });
    }
  }
  return rows;
}

interface SpendRow {
  team: string;
  service: string;
  cost: number;
}

/** AWS spend by team → service. */
function generateAwsSpend(): SpendRow[] {
  const data: Array<[string, string, number]> = [
    ['platform', 'EC2', 24_500],
    ['platform', 'RDS', 8_200],
    ['platform', 'S3', 3_100],
    ['platform', 'CloudWatch', 1_400],
    ['data', 'EMR', 18_600],
    ['data', 'Redshift', 12_800],
    ['data', 'S3', 9_200],
    ['data', 'Glue', 2_300],
    ['ml', 'SageMaker', 22_000],
    ['ml', 'EC2', 6_500],
    ['ml', 'S3', 4_100],
    ['frontend', 'CloudFront', 5_400],
    ['frontend', 'Lambda', 2_700],
    ['frontend', 'S3', 1_800],
  ];
  return data.map(([team, service, cost]) => ({ team, service, cost }));
}

/** Three-level: region → cluster → host with disk usage. */
function generateDiskUsage() {
  const regions = ['us-east-1', 'eu-west-1', 'ap-south-1'];
  const clusters = ['primary', 'replica', 'analytics'];
  const rows: Array<{ region: string; cluster: string; host: string; bytes: number }> = [];
  for (const region of regions) {
    for (const cluster of clusters) {
      const hostCount = 3 + Math.floor(Math.random() * 4);
      for (let i = 0; i < hostCount; i++) {
        rows.push({
          region,
          cluster,
          host: `${region}-${cluster}-${i}`,
          bytes: Math.round(50_000_000_000 * (0.2 + Math.random())),
        });
      }
    }
  }
  return rows;
}

/** Hosts colored by a numeric error_rate (sequential scale). */
function generateErrorRates() {
  const services = ['api', 'web', 'worker', 'gateway'];
  const rows: Array<{ service: string; host: string; requests: number; error_rate: number }> = [];
  for (const service of services) {
    for (let i = 0; i < 8; i++) {
      const isHot = Math.random() < 0.15;
      rows.push({
        service,
        host: `${service}-${i}`,
        requests: Math.round(2_000 + Math.random() * 12_000),
        error_rate: isHot ? 0.05 + Math.random() * 0.05 : Math.random() * 0.01,
      });
    }
  }
  return rows;
}

export const K8sPodCpu = meta.story({
  name: 'k8s pod CPU (group by namespace)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateK8sCpu() },
            group: ['namespace', 'pod'],
            value: 'cpu',
          },
        }}
      />,
    ),
});

export const AwsSpendByTeam = meta.story({
  name: 'AWS spend (currency format)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateAwsSpend() },
            group: ['team', 'service'],
            value: 'cost',
            color: 'team',
            scales: { value: { format: { currency: 'USD' } } },
          },
        }}
      />,
    ),
});

export const DiskUsageThreeLevels = meta.story({
  name: 'Disk usage (3-level drill-down)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateDiskUsage() },
            group: ['region', 'cluster', 'host'],
            value: 'bytes',
          },
        }}
      />,
    ),
});

export const ErrorRateHeatmap = meta.story({
  name: 'Error rate (sequential scale)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateErrorRates() },
            group: ['service', 'host'],
            value: 'requests',
            color: 'error_rate',
            scales: {
              color: { type: 'linear', scheme: 'turbo', format: 'percent' },
              value: { format: { number: { compact: true } } },
            },
          },
        }}
      />,
    ),
});

/** Latencies in milliseconds, shown using the auto-ranging duration format. */
function generateLatencies() {
  const services = ['api', 'web', 'worker', 'gateway'];
  const rows: Array<{ service: string; endpoint: string; total_latency_ms: number }> = [];
  for (const service of services) {
    for (let i = 0; i < 6; i++) {
      rows.push({
        service,
        endpoint: `/${service}/op-${i}`,
        total_latency_ms: Math.round(50 + Math.random() * 4_000),
      });
    }
  }
  return rows;
}

export const LatencyDuration = meta.story({
  name: 'Latency (duration format)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateLatencies() },
            group: ['service', 'endpoint'],
            value: 'total_latency_ms',
            scales: { value: { format: 'duration' } },
          },
        }}
      />,
    ),
});

/** Data that periodically refreshes — exercises the data-refresh transitions. */
function useAnimatedSpend() {
  const [rows, setRows] = useState(generateAwsSpend);
  useEffect(() => {
    const id = window.setInterval(() => {
      setRows((prev) =>
        prev.map((row) => ({
          ...row,
          cost: Math.max(500, Math.round(row.cost * (0.6 + Math.random() * 0.8))),
        })),
      );
    }, 1500);
    return () => window.clearInterval(id);
  }, []);
  return rows;
}

export const AnimatedRefresh = meta.story({
  name: 'Animated refresh (1.5s tick)',
  render: () => {
    const Inner = () => {
      const rows = useAnimatedSpend();
      return (
        <ElementStory
          block={{
            '@block/treemap': {
              from: { '@expr/data_table': rows },
              group: ['team', 'service'],
              value: 'cost',
              color: 'team',
              scales: { value: { format: { currency: 'USD' } } },
            },
          }}
        />
      );
    };
    return frame(<Inner />);
  },
});

export const SingleGroupColumn = meta.story({
  name: 'Group: single column shorthand',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateAwsSpend() },
            group: 'service',
            value: 'cost',
          },
        }}
      />,
    ),
});

export const ColorCategoricalForced = meta.story({
  name: 'Color: categorical (forced on numeric column)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateErrorRates() },
            group: ['service', 'host'],
            value: 'requests',
            color: 'error_rate',
            scales: { color: { type: 'categorical', scheme: 'tableau10', format: 'percent' } },
          },
        }}
      />,
    ),
});

export const ColorSequentialViridis = meta.story({
  name: 'Color: sequential (viridis scheme)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateErrorRates() },
            group: ['service', 'host'],
            value: 'requests',
            color: 'error_rate',
            scales: { color: { type: 'linear', scheme: 'viridis', format: 'percent' } },
          },
        }}
      />,
    ),
});

/**
 * A few dominant groups plus a long tail of tiny ones — the tail tiles into a
 * narrow column whose rects have no room for a header band.
 */
function generateLongTail() {
  const totals: Array<[string, number]> = [
    ['opus-5', 2_000],
    ['fable-5', 1_400],
    ['opus-5[1m]', 600],
    ['sonnet-5', 90],
    ['haiku-4.5', 40],
    ['sonnet-5[1m]', 25],
    ['haiku-3.5', 12],
  ];
  const efforts: Array<[string, number]> = [
    ['xhigh', 0.6],
    ['max', 0.25],
    ['high', 0.1],
    ['medium', 0.05],
  ];
  return totals.flatMap(([model, total]) =>
    efforts.map(([effort, share]) => ({ model, effort, cost: total * share })),
  );
}

export const LongTailGroups = meta.story({
  name: 'Long tail (groups too small for a header band)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': generateLongTail() },
            group: ['model', 'effort'],
            value: 'cost',
          },
        }}
      />,
    ),
});

export const EmptyState = meta.story({
  name: 'Empty state',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/treemap': {
            from: { '@expr/data_table': [] },
            group: ['namespace', 'pod'],
            value: 'cpu',
          },
        }}
      />,
    ),
});

/** Stable block factory for the transition harness — the query carries the refetch nonce. */
function treemapTransitionBlock(query: string): Block {
  return {
    '@block/treemap': {
      from: { '@expr/query': query },
      group: ['namespace', 'pod'],
      value: 'cpu',
    },
  };
}

function treemapTransitionTable(variant: 'data' | 'empty'): Table {
  if (variant === 'empty') {
    return Table.fromArrays({ namespace: [], pod: [], cpu: [] });
  }
  const namespace: string[] = [];
  const pod: string[] = [];
  const cpu: number[] = [];
  for (const ns of ['platform', 'checkout', 'ingest']) {
    for (let i = 0; i < 6; i++) {
      namespace.push(ns);
      pod.push(`${ns}-${String(i).padStart(2, '0')}`);
      cpu.push(Math.round(80 + Math.random() * 420));
    }
  }
  return Table.fromArrays({ namespace, pod, cpu });
}

export const Transitions = meta.story({
  name: 'Transitions (loading → resolved → refetch → error)',
  render: () => (
    <TransitionHarness
      frameId="treemap-transitions"
      makeBlock={treemapTransitionBlock}
      makeTable={treemapTransitionTable}
      height="360px"
    />
  ),
  play: async ({ canvasElement, step }) => {
    const canvas = within(canvasElement);
    await step('first load shows a skeleton', async () => {
      await canvas.findByTestId('block-skeleton');
    });
    await step('resolves to a treemap', async () => {
      await settleQuery(canvas, 'Resolve');
      await waitFor(() => expect(canvasElement.querySelector('svg')).toBeTruthy());
    });
    await step('refetch holds the treemap under a loading overlay', async () => {
      await userEvent.click(canvas.getByRole('button', { name: 'Refetch' }));
      await canvas.findByTestId('block-loading-overlay');
      expect(canvasElement.querySelector('svg'), 'stale treemap stays visible').toBeTruthy();
    });
    await step('refetch failure holds the treemap under an error overlay', async () => {
      await settleQuery(canvas, 'Reject');
      await canvas.findByRole('alert');
      expect(canvasElement.querySelector('svg'), 'stale treemap stays visible').toBeTruthy();
    });
  },
});

export const FirstLoadError = meta.story({
  name: 'First-load error (no stale content to keep)',
  render: () => (
    <TransitionHarness
      frameId="treemap-first-load-error"
      makeBlock={treemapTransitionBlock}
      makeTable={treemapTransitionTable}
      height="360px"
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('block-skeleton');
    await settleQuery(canvas, 'Reject');
    await canvas.findByTestId('block-error');
  },
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  render: () => (
    <Box p="lg">
      <HeightMatrix
        render={() => (
          <ElementStory
            block={{
              '@block/treemap': {
                from: { '@expr/data_table': generateK8sCpu() },
                group: ['namespace', 'pod'],
                value: 'cpu',
              },
            }}
          />
        )}
      />
    </Box>
  ),
});
