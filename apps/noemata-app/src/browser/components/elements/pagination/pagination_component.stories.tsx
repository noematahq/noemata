import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/pagination',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

const sampleData = Array.from({ length: 25 }, (_, i) => ({
  id: i + 1,
  name: `Item ${i + 1}`,
}));

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            displayed: { '@expr/state': { defaults: [] } },
          },
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              {
                '@block/foreach': {
                  fragment: {
                    from: { '@expr/get_context': 'displayed' },
                    '@block/text': {
                      text: {
                        '@expr/handlebars': '#{{row.id}} — {{row.name}}',
                      },
                    },
                  },
                },
              },
              {
                '@block/pagination': {
                  data: { '@expr/literal': sampleData },
                  displayed: { '@expr/context_state': 'displayed' },
                },
              },
            ],
          },
        },
      }}
    />
  ),
});

export const CustomPageSize = meta.story({
  name: 'Custom page size',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            displayed: { '@expr/state': { defaults: [] } },
          },
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              {
                '@block/foreach': {
                  fragment: {
                    from: { '@expr/get_context': 'displayed' },
                    '@block/text': {
                      text: {
                        '@expr/handlebars': '#{{row.id}} — {{row.name}}',
                      },
                    },
                  },
                },
              },
              {
                '@block/pagination': {
                  data: { '@expr/literal': sampleData },
                  displayed: { '@expr/context_state': 'displayed' },
                  page_size: 5,
                },
              },
            ],
          },
        },
      }}
    />
  ),
});

export const Compact = meta.story({
  name: 'Compact',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            displayed: { '@expr/state': { defaults: [] } },
          },
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              {
                '@block/foreach': {
                  fragment: {
                    from: { '@expr/get_context': 'displayed' },
                    '@block/text': {
                      text: {
                        '@expr/handlebars': '#{{row.id}} — {{row.name}}',
                      },
                      size: 'sm',
                    },
                  },
                },
              },
              {
                '@block/pagination': {
                  data: {
                    '@expr/literal': Array.from({ length: 50 }, (_, i) => ({
                      id: i + 1,
                      name: `Item ${i + 1}`,
                    })),
                  },
                  displayed: { '@expr/context_state': 'displayed' },
                  page_size: 5,
                  compact: true,
                },
              },
            ],
          },
        },
      }}
    />
  ),
});

export const EmptyData = meta.story({
  name: 'Empty data',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: {
            displayed: { '@expr/state': { defaults: [] } },
          },
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              {
                '@block/foreach': {
                  fragment: {
                    from: { '@expr/get_context': 'displayed' },
                    '@block/text': { text: { '@expr/handlebars': '{{row}}' } },
                  },
                },
              },
              {
                '@block/pagination': {
                  data: { '@expr/literal': [] },
                  displayed: { '@expr/context_state': 'displayed' },
                },
              },
            ],
          },
        },
      }}
    />
  ),
});

export const ReadOnlyPage = meta.story({
  name: 'Read-only page',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { displayed: { '@expr/state': { defaults: [] } } },
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              {
                '@block/foreach': {
                  fragment: {
                    from: { '@expr/get_context': 'displayed' },
                    '@block/text': {
                      text: { '@expr/handlebars': '#{{row.id}} — {{row.name}}' },
                    },
                  },
                },
              },
              {
                // Literal `page` (not a writable `Subject`) → pinned page, navigation disabled.
                '@block/pagination': {
                  data: { '@expr/literal': sampleData },
                  displayed: { '@expr/context_state': 'displayed' },
                  page_size: 5,
                  page: 2,
                },
              },
            ],
          },
        },
      }}
    />
  ),
});
