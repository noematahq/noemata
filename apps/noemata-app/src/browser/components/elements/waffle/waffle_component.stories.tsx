import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { ElementStory } from '../testing/element_story.tsx';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { StoryRouter } from '../testing/story_router.tsx';

const meta = preview.meta({
  title: '@element/waffle',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

function frame(children: React.ReactNode) {
  return (
    <Box w="100vw" h="100vh" p="lg">
      <Box w="100%" h="100%" borderWidth="1px" borderColor="border" borderRadius="md">
        {children}
      </Box>
    </Box>
  );
}

const PHASES = ['Running', 'Running', 'Running', 'Running', 'Pending', 'Failed'] as const;

/** Deterministic pod fleet: CPU cores, memory share, and phase per pod. */
function generatePods() {
  const namespaces = [
    { name: 'checkout', podCount: 64, baseCpu: 1.2 },
    { name: 'platform', podCount: 38, baseCpu: 0.6 },
    { name: 'ingest', podCount: 21, baseCpu: 2.4 },
    { name: 'kube-system', podCount: 12, baseCpu: 0.2 },
    { name: 'batch', podCount: 7, baseCpu: 0.9 },
  ];
  const rows: Array<{
    namespace: string;
    pod: string;
    cpu: number;
    mem_share: number;
    phase: string;
  }> = [];
  for (const ns of namespaces) {
    for (let i = 0; i < ns.podCount; i++) {
      const wobble = 0.35 + ((i * 7919) % 100) / 80;
      rows.push({
        namespace: ns.name,
        pod: `${ns.name}-${String(i).padStart(2, '0')}`,
        cpu: Math.round(ns.baseCpu * wobble * 100) / 100,
        mem_share: Math.round((((i * 37) % 97) / 97) * 100) / 100,
        phase: PHASES[(i * 13) % PHASES.length],
      });
    }
  }
  return rows;
}

/** One row per CPU core with a busy share. */
function generateCores(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    core: `${i}`,
    busy: Math.round((0.08 + 0.9 * Math.abs(Math.sin(i * 2.4))) * 100) / 100,
  }));
}

export const LongEntityNames = meta.story({
  name: 'interaction: long entity name with label',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: {
              '@expr/data_table': [
                {
                  cell: '@frames/@clickhouse/detectors.workflows.json#error_watchlist b8a6f06b4e23c1d97a5f0e3b6c8d2a41',
                  alert: 'Error watchlist',
                  severity: 'critical',
                },
                {
                  cell: '@frames/@clickhouse/detectors.workflows.json#slow_queries 0c41d2e8a7b3f956d1e4a8c2b7f30951',
                  alert: 'Slow queries',
                  severity: 'warning',
                },
              ],
            },
            entity: 'cell',
            label: 'alert',
            color: 'severity',
          },
        }}
      />,
    ),
  play: async ({ canvasElement }) => {
    const cell = await waitFor(
      () => {
        const found = canvasElement.querySelector(
          '[data-waffle-cell^="@frames/@clickhouse/detectors.workflows.json#error"]',
        );
        expect(found).not.toBeNull();
        return found!;
      },
      { timeout: 10_000 },
    );
    await userEvent.hover(cell);
    const body = within(canvasElement.ownerDocument.body);
    // The legend also shows `critical`, so the value is looked up inside the tooltip.
    const title = await body.findByTitle('Error watchlist');
    expect(within(title.parentElement!).getByText('critical')).toBeInTheDocument();
  },
});

export const PodCpuThreshold = meta.story({
  name: 'pod CPU (threshold scale, grouped)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            color: 'cpu',
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'oranges' } },
          },
        }}
      />,
    ),
});

export const PodPhases = meta.story({
  name: 'pod phases (categorical)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            color: 'phase',
            scales: {
              color: {
                domain: ['Running', 'Pending', 'Failed'],
                range: [
                  'var(--chakra-colors-green-500)',
                  'var(--chakra-colors-orange-400)',
                  'var(--chakra-colors-red-500)',
                ],
              },
            },
          },
        }}
      />,
    ),
});

export const HexUtilization = meta.story({
  name: 'hex: memory fill level (bottom-up)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            color: 'cpu',
            fill: 'mem_share',
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'blues' } },
          },
        }}
      />,
    ),
});

export const FillFromCenter = meta.story({
  name: 'fill from center (hex)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            color: 'cpu',
            fill: { expression: 'mem_share', origin: 'center' },
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'blues' } },
          },
        }}
      />,
    ),
});

export const FillFromCenterSquares = meta.story({
  name: 'fill from center (square, wide gap)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            shape: 'square',
            cell_gap: 6,
            color: 'cpu',
            fill: { expression: 'mem_share', origin: 'center' },
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'oranges' } },
          },
        }}
      />,
    ),
});

export const PerCoreUngrouped = meta.story({
  name: 'per-core busy share (ungrouped, percent)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generateCores(12) },
            entity: 'core',
            color: 'busy',
            fill: 'busy',
            scales: {
              color: {
                type: 'threshold',
                domain: [0.5, 0.8, 0.95],
                scheme: 'oranges',
                format: 'percent',
              },
            },
          },
        }}
      />,
    ),
});

export const SquareCells = meta.story({
  name: 'squares: pod CPU (shape: square)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            shape: 'square',
            color: 'cpu',
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'oranges' } },
          },
        }}
      />,
    ),
});

export const NoLegend = meta.story({
  name: 'without legend (legend: false)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            shape: 'square',
            color: 'cpu',
            fill: 'mem_share',
            legend: false,
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'oranges' } },
          },
        }}
      />,
    ),
});

export const AiryGap = meta.story({
  name: 'spaced cells (cell_gap: 6)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods() },
            entity: 'pod',
            group: 'namespace',
            cell_gap: 6,
            color: 'cpu',
            scales: { color: { type: 'threshold', domain: [0.5, 1, 2], scheme: 'oranges' } },
          },
        }}
      />,
    ),
});

export const HostFleet = meta.story({
  name: 'host fleet (6 zones, multi-row clusters)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: {
              '@expr/data_table': Array.from({ length: 260 }, (_, i) => ({
                host: `host-${String(i).padStart(3, '0')}`,
                zone: `${['us-east', 'us-west', 'eu-west'][i % 3]}-${1 + (i % 2)}`,
                cpu_share: Math.round(Math.abs(Math.sin(i * 1.7)) * 100) / 100,
              })),
            },
            entity: 'host',
            group: 'zone',
            color: 'cpu_share',
            fill: 'cpu_share',
            scales: {
              color: {
                type: 'threshold',
                domain: [0.5, 0.8, 0.95],
                scheme: 'oranges',
                format: 'percent',
              },
            },
          },
        }}
      />,
    ),
});

export const Overflow = meta.story({
  name: 'overflow (2000 pods, limit + chips + footer)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: {
              '@expr/data_table': Array.from({ length: 2000 }, (_, i) => ({
                pod: `pod-${String(i).padStart(4, '0')}`,
                zone: `zone-${i % 3}`,
                cpu: ((i * 31) % 400) / 100,
              })),
            },
            entity: 'pod',
            group: 'zone',
            color: 'cpu',
          },
        }}
      />,
    ),
});

export const LinkedCells = meta.story({
  name: 'link mode (cell = real anchor)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods().slice(0, 20) },
            entity: 'pod',
            group: 'namespace',
            color: 'cpu',
            cell_trigger: {
              link: { to: { '@expr/handlebars': 'https://example.com/pods/{{pod}}' } },
            },
          },
        }}
      />,
    ),
});

export const ClickPeek = meta.story({
  name: 'click mode (drawer peek)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': generatePods().slice(0, 20) },
            entity: 'pod',
            group: 'namespace',
            color: 'cpu',
            cell_trigger: {
              click: {
                '@block/drawer': {
                  title: { '@expr/handlebars': 'Pod {{pod}}' },
                  '@block/text': { '@expr/handlebars': 'CPU: {{cpu}} cores · phase {{phase}}' },
                },
              },
            },
          },
        }}
      />,
    ),
});

export const PeekCells = meta.story({
  name: 'peek mode (anchor that opens a drawer)',
  // `@element/link` reads the ambient search params from the router.
  render: () => (
    <StoryRouter pathname="/@frames/pods">
      {frame(
        <ElementStory
          block={{
            '@block/waffle': {
              from: { '@expr/data_table': generatePods().slice(0, 20) },
              entity: 'pod',
              group: 'namespace',
              color: 'cpu',
              cell_trigger: {
                peek: {
                  link: { to: { '@expr/handlebars': 'https://example.com/pods/{{pod}}' } },
                  click: {
                    '@block/drawer': {
                      title: { '@expr/handlebars': 'Pod {{pod}}' },
                      '@block/text': { '@expr/handlebars': 'CPU: {{cpu}} cores · phase {{phase}}' },
                    },
                  },
                },
              },
            },
          }}
        />,
      )}
    </StoryRouter>
  ),
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  render: () => (
    <Box p="lg">
      <HeightMatrix
        render={() => (
          <ElementStory
            block={{
              '@block/waffle': {
                from: { '@expr/data_table': generatePods() },
                entity: 'pod',
                group: 'namespace',
                color: 'cpu',
              },
            }}
          />
        )}
      />
    </Box>
  ),
});

export const EmptyState = meta.story({
  name: 'empty (authored message)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: { '@expr/data_table': [] },
            entity: 'pod',
            empty: 'No pods reported in this window.',
          },
        }}
      />,
    ),
});

export const HoverTooltip = meta.story({
  name: 'interaction: hover shows tooltip',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/waffle': {
            from: {
              '@expr/data_table': [
                { pod: 'alpha', cpu: 2.5 },
                { pod: 'beta', cpu: 0.5 },
              ],
            },
            entity: 'pod',
            color: 'cpu',
          },
        }}
      />,
    ),
  play: async ({ canvasElement }) => {
    const cell = await waitFor(
      () => {
        const found = canvasElement.querySelector('[data-waffle-cell="alpha"]');
        expect(found).not.toBeNull();
        return found!;
      },
      { timeout: 10_000 },
    );
    await userEvent.hover(cell);
    const body = within(canvasElement.ownerDocument.body);
    await waitFor(() => {
      expect(body.getByText('alpha')).toBeInTheDocument();
      expect(body.getByText('cpu')).toBeInTheDocument();
      expect(body.getByText('2.5')).toBeInTheDocument();
    });
  },
});
