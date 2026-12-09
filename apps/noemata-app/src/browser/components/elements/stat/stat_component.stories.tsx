import { HStack } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Table } from '@noemata/table/table.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { pairedSparkline, pairedValue, sparklineValues } from '../testing/paired_table.ts';

const meta = preview.meta({
  title: '@element/stat',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

function generateSparkline(n: number, base: number, amplitude: number, phase = 0): Table {
  return Table.fromArrays({
    x: Array.from({ length: n }, (_, i) => i),
    y: sparklineValues(n, base, amplitude, phase),
  });
}

export const Default = meta.story({
  name: 'Default',
  render: () => <ElementStory block={{ '@block/stat': { title: 'Active users', value: 12483 } }} />,
});

export const WithFormat = meta.story({
  name: 'With format',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'p95 latency',
          value: 1240,
          format: { duration: { input: 'milliseconds', output: 'auto' } },
        },
      }}
    />
  ),
});

export const PositiveDelta = meta.story({
  name: 'Positive delta',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'Throughput',
          from: pairedValue(8420, 7100),
          value: 'Value',
        },
      }}
    />
  ),
});

export const NegativeDelta = meta.story({
  name: 'Negative delta',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'Error rate',
          from: pairedValue(0.012, 0.018),
          value: 'Value',
          format: 'percent',
        },
      }}
    />
  ),
});

export const ZeroBackground = meta.story({
  name: 'Zero background',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'New signups',
          from: pairedValue(42, 0),
          value: 'Value',
        },
      }}
    />
  ),
});

export const BackgroundLabel = meta.story({
  name: 'Background label',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'Throughput',
          from: pairedValue(8420, 7100),
          value: 'Value',
          label: 'vs 1 week ago',
        },
      }}
    />
  ),
});

export const LabelWithoutBackground = meta.story({
  name: 'Label without background',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'Live instances',
          value: 16,
          label: '2 server · 2 runner · 10 client',
        },
      }}
    />
  ),
});

export const BackgroundLabelWithoutDelta = meta.story({
  name: 'Background label without delta',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'Throughput',
          from: pairedValue(8420, null),
          value: 'Value',
          label: 'vs 1 week ago',
        },
      }}
    />
  ),
});

export const AbsoluteDelta = meta.story({
  name: 'Absolute delta',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'p95 latency',
          from: pairedValue(1240, 1100),
          value: 'Value',
          format: { duration: { input: 'milliseconds', output: 'auto' } },
          delta: 'absolute',
          polarity: 'negative',
          label: 'vs yesterday',
        },
      }}
    />
  ),
});

export const NullValue = meta.story({
  name: 'Null value',
  render: () => <ElementStory block={{ '@block/stat': { title: 'No data', value: null } }} />,
});

export const Currency = meta.story({
  name: 'Currency',
  render: () => (
    <ElementStory
      block={{
        '@block/stat': {
          title: 'Revenue',
          from: pairedValue(124538.5, 110000),
          value: 'Value',
          format: { currency: 'USD' },
        },
      }}
    />
  ),
});

export const WithSparkline = meta.story({
  name: 'With sparkline',
  render: () => (
    <div style={{ width: 280, height: 120 }}>
      <ElementStory
        block={{
          '@block/stat': {
            title: 'p95 latency',
            value: 1240,
            format: { duration: { input: 'milliseconds', output: 'auto' } },
            series: {
              from: generateSparkline(60, 1100, 200),
              x: 'x',
              value: 'y',
            },
          },
        }}
      />
    </div>
  ),
});

export const WithBackgroundSparkline = meta.story({
  name: 'With background sparkline',
  render: () => (
    <div style={{ width: 280, height: 120 }}>
      <ElementStory
        block={{
          '@block/stat': {
            title: 'Throughput',
            from: pairedValue(8420, 7100),
            value: 'Value',
            series: {
              from: pairedSparkline(60, 8200, 800),
              x: 'x',
              value: 'y',
            },
            label: 'vs previous period',
          },
        }}
      />
    </div>
  ),
});

export const AreaAndBarSeries = meta.story({
  name: 'Area and bar series',
  render: () => (
    <HStack gap="lg" alignItems="stretch">
      {(['area', 'bar'] as const).map((mark) => (
        <div key={mark} style={{ width: 280, height: 120 }}>
          <ElementStory
            block={{
              '@block/stat': {
                title: `Throughput (${mark})`,
                from: pairedValue(8420, 7100),
                value: 'Value',
                series: { from: pairedSparkline(24, 8200, 800), x: 'x', value: 'y', mark },
              },
            }}
          />
        </div>
      ))}
    </HStack>
  ),
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  parameters: { layout: 'fullscreen' },
  render: () => (
    <HeightMatrix
      render={() => (
        <ElementStory
          block={{
            '@block/stat': {
              title: 'p95 latency',
              from: pairedValue(1240, 1100),
              value: 'Value',
              format: { duration: { input: 'milliseconds', output: 'auto' } },
              series: { from: generateSparkline(60, 1100, 200), x: 'x', value: 'y' },
            },
          }}
        />
      )}
    />
  ),
});

export const SparklineOnly = meta.story({
  name: 'Sparkline only (no background)',
  render: () => (
    <div style={{ width: 280, height: 120 }}>
      <ElementStory
        block={{
          '@block/stat': {
            title: 'Error rate',
            value: 0.012,
            format: 'percent',
            series: {
              from: generateSparkline(60, 0.014, 0.005),
              x: 'x',
              value: 'y',
            },
          },
        }}
      />
    </div>
  ),
});

/**
 * Compact stats in one card: the card title above small muted stat labels, the
 * values as the dominant text, a fixed-height sparkline strip, and dividers
 * between the stats. Inside the card the stats draw no surface and no padding.
 * The card and two stats carry a `description`, drawn as an info icon.
 */
export const CompactInCard = meta.story({
  name: 'Compact stats in a card',
  render: () => (
    <div style={{ width: 340 }}>
      <ElementStory
        block={{
          '@block/panel': {
            title: 'Are users happy?',
            description: 'Browser experience across every Noemata client.',
            height: 'auto',
            '@block/column': {
              gap: 'sm',
              divider: true,
              items: [
                {
                  '@block/stat': {
                    title: 'Page load p75',
                    description: 'The 75th-percentile time for the browser to load a page.',
                    compact: true,
                    height: 'auto',
                    from: pairedValue(453, 528),
                    value: 'Value',
                    format: { duration: { input: 'milliseconds' } },
                    polarity: 'negative',
                    label: 'vs previous',
                    series: { from: generateSparkline(40, 450, 80), x: 'x', value: 'y' },
                  },
                },
                {
                  '@block/stat': {
                    title: 'Client errors',
                    description: 'Error-level log records the browser client sent.',
                    compact: true,
                    height: 'auto',
                    from: pairedValue(416, 240),
                    value: 'Value',
                    polarity: 'negative',
                    label: 'vs previous',
                    series: { from: generateSparkline(40, 12, 6, 1), x: 'x', value: 'y' },
                  },
                },
                {
                  '@block/stat': {
                    title: 'Live instances',
                    compact: true,
                    height: 'auto',
                    value: 16,
                    label: '2 server · 2 runner · 10 client',
                  },
                },
              ],
            },
          },
        }}
      />
    </div>
  ),
});
