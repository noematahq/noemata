import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/sidebar',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
  // The sidebar fills its container's height; give it a fixed-height flex row
  // so the open rail stretches vertically and the body has room to scroll.
  decorators: [
    (Story) => (
      <Box height="400px" display="flex">
        <Story />
      </Box>
    ),
  ],
});

// `open` is seeded with a writable in-memory state so the toggle works in the
// story; omitting it would leave the sidebar collapsed (the default).
const open = { '@expr/state': { defaults: true } };

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/sidebar': {
          title: 'Navigation',
          open,
          '@block/stack': {
            direction: 'column',
            items: [
              { '@block/text': 'Overview' },
              { '@block/text': 'Services' },
              { '@block/text': 'Traces' },
              { '@block/text': 'Logs' },
            ],
          },
        },
      }}
    />
  ),
});

export const CollapsedByDefault = meta.story({
  name: 'Collapsed by default',
  render: () => (
    <ElementStory
      block={{
        '@block/sidebar': {
          title: 'Navigation',
          '@block/text': 'Hidden until expanded',
        },
      }}
    />
  ),
});

export const NoTitle = meta.story({
  name: 'No title',
  render: () => (
    <ElementStory
      block={{
        '@block/sidebar': {
          open,
          '@block/stack': {
            direction: 'column',
            items: [{ '@block/text': 'A sidebar with no header label' }],
          },
        },
      }}
    />
  ),
});

export const CustomIcon = meta.story({
  name: 'Custom collapsed icon',
  render: () => (
    <ElementStory
      block={{
        '@block/sidebar': {
          title: 'Menu',
          icon: 'menu',
          '@block/text': 'Collapse to see the custom reopen icon',
        },
      }}
    />
  ),
});

export const NestedContent = meta.story({
  name: 'Nested content',
  render: () => (
    <ElementStory
      block={{
        '@block/sidebar': {
          title: 'Filters',
          open,
          '@block/stack': {
            direction: 'column',
            items: [
              { '@block/text': { text: 'Environment', size: 'sm', color: 'muted' } },
              { '@block/text': 'production' },
              { '@block/text': 'staging' },
              { '@block/text': { text: 'Region', size: 'sm', color: 'muted' } },
              { '@block/text': 'us-east-1' },
              { '@block/text': 'eu-west-1' },
            ],
          },
        },
      }}
    />
  ),
});
