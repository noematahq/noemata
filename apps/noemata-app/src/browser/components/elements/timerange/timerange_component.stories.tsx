import { preview } from '@noemata/stories/.storybook/preview.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/timerange',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
  // Pin the trigger near the top so the (downward, right-aligned) popover has
  // room to render fully rather than being clipped by a centered layout.
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '12px' }}>
        <Story />
      </div>
    ),
  ],
});

export const Default = meta.story({
  name: 'Default (Last 15 minutes)',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: { value: -15, unit: 'minutes' },
                    label: 'Last 15 minutes',
                  },
                },
              },
            },
          },
          '@block/timerange': {},
        },
      }}
    />
  ),
});

export const Last1Hour = meta.story({
  name: 'Last 1 hour',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: { value: -1, unit: 'hours' },
                    label: 'Last 1 hour',
                  },
                },
              },
            },
          },
          '@block/timerange': {},
        },
      }}
    />
  ),
});

export const Last24Hours = meta.story({
  name: 'Last 24 hours',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: { value: -24, unit: 'hours' },
                    label: 'Last 24 hours',
                  },
                },
              },
            },
          },
          '@block/timerange': {},
        },
      }}
    />
  ),
});

export const Today = meta.story({
  name: 'Today',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: 'now/d',
                    to: 'now',
                    label: 'Today',
                  },
                },
              },
            },
          },
          '@block/timerange': {},
        },
      }}
    />
  ),
});

export const Last7Days = meta.story({
  name: 'Last 7 days',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: 'now-7d',
                    label: 'Last 7 days',
                  },
                },
              },
            },
          },
          '@block/timerange': {},
        },
      }}
    />
  ),
});

export const CustomBinding = meta.story({
  name: 'Custom binding key',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            myTimerange: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: { value: -30, unit: 'minutes' },
                    label: 'Last 30 minutes',
                  },
                },
              },
            },
          },
          '@block/timerange': {
            timerange: { '@expr/context_state': 'myTimerange' },
          },
        },
      }}
    />
  ),
});

export const WithSiblingText = meta.story({
  name: 'With sibling text',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: { value: -1, unit: 'hours' },
                    label: 'Last 1 hour',
                  },
                },
              },
            },
          },
          '@block/row': {
            items: [{ '@block/text': { text: 'Filter by time:' } }, { '@block/timerange': {} }],
          },
        },
      }}
    />
  ),
});

export const ReadOnly = meta.story({
  name: 'Read-only',
  render: () => (
    <ElementStory
      block={{
        // A literal timerange (not a writable `Subject`) → the picker can't be opened.
        '@block/timerange': {
          timerange: {
            '@expr/literal': {
              start: Date.parse('2024-01-01T00:00:00Z'),
              end: Date.parse('2024-01-08T00:00:00Z'),
              label: 'Jan 1–8, 2024',
            },
          },
        },
      }}
    />
  ),
});

export const WithComparison = meta.story({
  name: 'With comparison (Day before)',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': {
                defaults: {
                  '@expr/timerange': {
                    from: { value: -1, unit: 'hours' },
                    label: 'Last 1 hour',
                    comparison: { value: -1, unit: 'days' },
                  },
                },
              },
            },
          },
          '@block/timerange': { comparison: true },
        },
      }}
    />
  ),
});
