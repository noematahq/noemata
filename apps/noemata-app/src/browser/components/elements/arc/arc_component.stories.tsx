import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/arc',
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

/** HTTP requests broken down by status class. */
const statusClasses = [
  { status: '2xx', requests: 84_200 },
  { status: '3xx', requests: 9_800 },
  { status: '4xx', requests: 4_100 },
  { status: '5xx', requests: 1_300 },
];

/** Span count by service — a wider categorical breakdown. */
const spansByService = [
  { service: 'checkout', spans: 41_000 },
  { service: 'catalog', spans: 33_500 },
  { service: 'payments', spans: 28_200 },
  { service: 'shipping', spans: 15_400 },
  { service: 'search', spans: 12_900 },
  { service: 'auth', spans: 7_600 },
];

export const Pie = meta.story({
  name: 'Pie (HTTP status classes)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/arc': {
            pie: {
              from: { '@expr/data_table': statusClasses },
              group: 'status',
              value: 'requests',
              scales: { value: { format: { number: { compact: true } } } },
            },
          },
        }}
      />,
    ),
});

export const Donut = meta.story({
  name: 'Donut (default hole + center total)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/arc': {
            donut: {
              from: { '@expr/data_table': spansByService },
              group: 'service',
              value: 'spans',
              scales: { value: { format: { number: { compact: true } } } },
            },
          },
        }}
      />,
    ),
});

/** Cloud spend nested team → service → resource (three rings). */
const spendHierarchy = [
  { team: 'platform', service: 'compute', resource: 'EC2', cost: 24_500 },
  { team: 'platform', service: 'compute', resource: 'Lambda', cost: 6_500 },
  { team: 'platform', service: 'storage', resource: 'S3', cost: 9_200 },
  { team: 'data', service: 'analytics', resource: 'Redshift', cost: 18_600 },
  { team: 'data', service: 'analytics', resource: 'EMR', cost: 12_800 },
  { team: 'data', service: 'storage', resource: 'S3', cost: 4_100 },
  { team: 'ml', service: 'training', resource: 'SageMaker', cost: 22_000 },
  { team: 'ml', service: 'training', resource: 'GPU', cost: 8_400 },
];

export const Sunburst = meta.story({
  name: 'Sunburst (team → service → resource)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/arc': {
            sunburst: {
              from: { '@expr/data_table': spendHierarchy },
              group: ['team', 'service', 'resource'],
              value: 'cost',
              scales: { value: { format: { currency: 'USD' } } },
            },
          },
        }}
      />,
    ),
});

export const SunburstDonut = meta.story({
  name: 'Sunburst with a center hole',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/arc': {
            sunburst: {
              from: { '@expr/data_table': spendHierarchy },
              group: ['team', 'service', 'resource'],
              value: 'cost',
              inner_radius: 0.25,
              scales: { value: { format: { currency: 'USD' } } },
            },
          },
        }}
      />,
    ),
});

export const DonutCustomScheme = meta.story({
  name: 'Donut (custom inner_radius + scheme)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/arc': {
            donut: {
              from: { '@expr/data_table': spansByService },
              group: 'service',
              value: 'spans',
              inner_radius: 0.35,
              scales: {
                color: { scheme: 'set2' },
                value: { format: { number: { compact: true } } },
              },
            },
          },
        }}
      />,
    ),
});

export const Empty = meta.story({
  name: 'Empty data',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/arc': {
            pie: {
              from: { '@expr/data_table': [] },
              group: 'status',
              value: 'requests',
            },
          },
        }}
      />,
    ),
});
