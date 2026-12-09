import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { pairedValue } from '../testing/paired_table.ts';

const meta = preview.meta({
  title: '@element/layers',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <div style={{ width: 320, height: 120 }}>
      <ElementStory
        block={{
          '@block/layers': [
            {
              '@block/plot': {
                multi: {
                  from: {
                    '@expr/data_table': Array.from({ length: 40 }, (_, i) => ({
                      x: i,
                      y: 50 + Math.sin(i / 4) * 20 + Math.random() * 10,
                    })),
                  },
                  marks: [
                    {
                      area_y: {
                        x: 'x',
                        y: 'y',
                        color: { literal: 'steelblue' },
                        fill_opacity: 0.2,
                      },
                    },
                    { line_y: { x: 'x', y: 'y', color: { literal: 'steelblue' } } },
                  ],
                },
              },
            },
            {
              '@block/stat': {
                title: 'p95 latency',
                from: pairedValue(1240, 980),
                value: 'Value',
                format: { duration: { input: 'milliseconds', output: 'auto' } },
              },
            },
          ],
        }}
      />
    </div>
  ),
});

export const TwoSparklines = meta.story({
  name: 'Two sparklines',
  render: () => (
    <div style={{ width: 320, height: 120 }}>
      <ElementStory
        block={{
          '@block/layers': [
            {
              '@block/plot': {
                line_y: {
                  from: {
                    '@expr/data_table': Array.from({ length: 40 }, (_, i) => ({
                      x: i,
                      y: 30 + Math.sin(i / 5) * 10,
                    })),
                  },
                  x: 'x',
                  y: 'y',
                  color: { literal: 'gray' },
                  opacity: 0.4,
                },
              },
            },
            {
              '@block/plot': {
                line_y: {
                  from: {
                    '@expr/data_table': Array.from({ length: 40 }, (_, i) => ({
                      x: i,
                      y: 50 + Math.sin(i / 4) * 20 + Math.random() * 5,
                    })),
                  },
                  x: 'x',
                  y: 'y',
                  color: { literal: 'steelblue' },
                },
              },
            },
            {
              '@block/stat': {
                title: 'Throughput',
                from: pairedValue(8420, 7100),
                value: 'Value',
              },
            },
          ],
        }}
      />
    </div>
  ),
});

export const PropsForm = meta.story({
  name: 'Props form',
  render: () => (
    <div style={{ width: 240, height: 80 }}>
      <ElementStory
        block={{
          '@block/layers': {
            layers: [
              { '@block/box': { block: { '@block/text': 'background' } } },
              { '@block/badge': { title: 'overlay', color: 'success' } },
            ],
          },
        }}
      />
    </div>
  ),
});

export const SingleChild = meta.story({
  name: 'Single child',
  render: () => <ElementStory block={{ '@block/layers': [{ '@block/text': 'just one layer' }] }} />,
});
