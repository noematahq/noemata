import { Stack, Text } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/grid',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': [{ '@block/text': 'Cell 1' }, { '@block/text': 'Cell 2' }],
      }}
    />
  ),
});

export const TwoByTwo = meta.story({
  name: '2×2 layout',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          items: [
            { cols: 6, rows: 4, '@block/text': 'Top Left' },
            { cols: 6, rows: 4, '@block/text': 'Top Right' },
            { cols: 6, rows: 4, '@block/text': 'Bottom Left' },
            { cols: 6, rows: 4, '@block/text': 'Bottom Right' },
          ],
        },
      }}
    />
  ),
});

export const ExplicitPositions = meta.story({
  name: 'Explicit positions',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          items: [
            { x: 0, y: 0, cols: 4, rows: 3, '@block/badge': { title: 'A', color: 'success' } },
            { x: 4, y: 0, cols: 4, rows: 3, '@block/badge': { title: 'B', color: 'warning' } },
            { x: 8, y: 0, cols: 4, rows: 3, '@block/badge': { title: 'C', color: 'error' } },
          ],
        },
      }}
    />
  ),
});

export const VariedHeights = meta.story({
  name: 'Varied row spans (fixed height)',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          items: [
            { cols: 4, rows: 2, '@block/text': 'Short — 2 rows' },
            { cols: 4, rows: 6, '@block/text': 'Tall — 6 rows' },
            { cols: 4, rows: 3, '@block/text': 'Medium — 3 rows' },
            { cols: 4, rows: 4, '@block/text': 'Medium — 4 rows' },
            { cols: 4, rows: 2, '@block/text': 'Short — 2 rows' },
            { cols: 4, rows: 5, '@block/text': 'Tall — 5 rows' },
          ],
        },
      }}
    />
  ),
});

export const MixedSpans = meta.story({
  name: 'Mixed column spans',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          items: [
            { cols: 12, rows: 2, '@block/badge': { title: 'Header (full width)', color: 'info' } },
            { cols: 8, rows: 5, '@block/text': 'Main content (8 cols × 5 rows)' },
            { cols: 4, rows: 3, '@block/text': 'Sidebar top (4 cols × 3 rows)' },
            { cols: 4, rows: 2, '@block/text': 'Sidebar bottom (4 cols × 2 rows)' },
            { cols: 6, rows: 3, '@block/text': 'Footer left (6 cols × 3 rows)' },
            { cols: 6, rows: 3, '@block/text': 'Footer right (6 cols × 3 rows)' },
          ],
        },
      }}
    />
  ),
});

export const Nested = meta.story({
  name: 'Nested grids',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          items: [
            {
              cols: 6,
              rows: 8,
              '@block/grid': {
                cols: 12,
                items: [
                  { cols: 12, rows: 2, '@block/badge': { title: 'Nested A', color: 'success' } },
                  { cols: 6, rows: 3, '@block/text': 'A1' },
                  { cols: 6, rows: 3, '@block/text': 'A2' },
                  { cols: 12, rows: 3, '@block/text': 'A3' },
                ],
              },
            },
            {
              cols: 6,
              rows: 8,
              '@block/grid': {
                cols: 12,
                items: [
                  { cols: 12, rows: 2, '@block/badge': { title: 'Nested B', color: 'warning' } },
                  { cols: 4, rows: 3, '@block/text': 'B1' },
                  { cols: 4, rows: 3, '@block/text': 'B2' },
                  { cols: 4, rows: 3, '@block/text': 'B3' },
                  { cols: 12, rows: 3, '@block/text': 'B4' },
                ],
              },
            },
          ],
        },
      }}
    />
  ),
});

export const DeeplyNested = meta.story({
  name: 'Deeply nested grids',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          items: [
            { cols: 12, rows: 2, '@block/badge': { title: 'Outer header', color: 'info' } },
            {
              cols: 8,
              rows: 10,
              '@block/grid': {
                cols: 12,
                items: [
                  { cols: 12, rows: 2, '@block/badge': { title: 'Level 2', color: 'success' } },
                  {
                    cols: 12,
                    rows: 8,
                    '@block/grid': {
                      cols: 12,
                      items: [
                        { cols: 6, rows: 4, '@block/text': 'Level 3 — left' },
                        { cols: 6, rows: 4, '@block/text': 'Level 3 — right' },
                        { cols: 12, rows: 4, '@block/text': 'Level 3 — bottom' },
                      ],
                    },
                  },
                ],
              },
            },
            { cols: 4, rows: 4, '@block/text': 'Side top' },
            { cols: 4, rows: 6, '@block/text': 'Side bottom (taller)' },
          ],
        },
      }}
    />
  ),
});

/** The same two-cell grid rendered at several fixed row heights. */
const ROW_HEIGHTS = ['12r', '24r', '40r'] as const;

export const FixedRowHeights = meta.story({
  name: 'Fixed row heights',
  parameters: { layout: 'fullscreen' },
  render: () => (
    <Stack gap="xl" p="lg" maxW="720px">
      {ROW_HEIGHTS.map((row_height) => (
        <Stack key={row_height} gap="xs">
          <Text textStyle="caption">
            row_height={row_height} → 2-row cell = {Number.parseInt(row_height, 10) * 2}r
          </Text>
          <ElementStory
            block={{
              '@block/grid': {
                cols: 12,
                row_height,
                items: [
                  { cols: 6, rows: 2, '@block/badge': { title: 'Left', color: 'info' } },
                  { cols: 6, rows: 2, '@block/badge': { title: 'Right', color: 'success' } },
                ],
              },
            }}
          />
        </Stack>
      ))}
    </Stack>
  ),
});

/** Demo data for the height-filling cells. */
const tableRows = Array.from({ length: 30 }, (_, i) => ({
  service: ['api-gateway', 'database', 'worker', 'cache'][i % 4],
  latency: Math.round(20 + Math.abs(Math.sin(i)) * 500),
}));

const fillingComponentsBlock: Block = {
  '@block/grid': {
    cols: 12,
    row_height: '24r',
    items: [
      { cols: 4, rows: 1, '@block/stat': { title: 'Active services', value: 42 } },
      { cols: 4, rows: 1, '@block/stat': { title: 'Error rate', value: 0.012, format: 'percent' } },
      { cols: 4, rows: 1, '@block/stat': { title: 'p95 latency', value: 1240 } },
      {
        cols: 6,
        rows: 3,
        '@block/table': {
          columns: [
            { title: 'Service', value: 'service' },
            { title: 'Latency (ms)', value: 'latency' },
          ],
          from: { '@expr/data_table': tableRows },
        },
      },
      {
        cols: 6,
        rows: 3,
        '@block/plot': {
          bar_y: {
            from: { '@expr/data_table': tableRows },
            x: 'service',
            y: 'latency',
            color: { literal: 'steelblue' },
            scales: { x: { type: 'band' } },
          },
        },
      },
    ],
  },
};

export const FillingComponents = meta.story({
  name: 'Height-filling components (table + plot scroll/fill their cells)',
  render: () => <ElementStory block={fillingComponentsBlock} />,
});

export const SpanDefaults = meta.story({
  name: 'Per-item span defaults (default_cols / default_rows)',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          // Every item is a 4-col × 2-row tile without repeating cols/rows;
          // the last item opts out with an explicit span.
          default_cols: 4,
          default_rows: 2,
          items: [
            { '@block/badge': { title: 'A (default 4×2)', color: 'info' } },
            { '@block/badge': { title: 'B (default 4×2)', color: 'success' } },
            { '@block/badge': { title: 'C (default 4×2)', color: 'warning' } },
            { cols: 12, rows: 1, '@block/badge': { title: 'D (explicit 12×1)', color: 'error' } },
          ],
        },
      }}
    />
  ),
});

export const NestedFixed = meta.story({
  name: 'Nested grids (fixed height)',
  render: () => (
    <ElementStory
      block={{
        '@block/grid': {
          cols: 12,
          row_height: '24r',
          items: [
            {
              cols: 6,
              rows: 4,
              '@block/grid': {
                cols: 6,
                row_height: '10r',
                default_cols: 3,
                default_rows: 2,
                items: [
                  { cols: 6, rows: 1, '@block/badge': { title: 'Inner header', color: 'info' } },
                  { '@block/text': 'A1' },
                  { '@block/text': 'A2' },
                ],
              },
            },
            {
              cols: 6,
              rows: 4,
              '@block/table': {
                columns: [
                  { title: 'Service', value: 'service' },
                  { title: 'Latency (ms)', value: 'latency' },
                ],
                from: { '@expr/data_table': tableRows },
              },
            },
          ],
        },
      }}
    />
  ),
});
