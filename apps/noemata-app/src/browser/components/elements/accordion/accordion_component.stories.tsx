import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/accordion',
  component: ElementStory,
  parameters: { layout: 'centered' },
  // The accordion fills its container; give it a fixed-width box so the story
  // shows a stable width rather than sizing to each panel's content.
  decorators: [
    (Story) => (
      <Box width="400px">
        <Story />
      </Box>
    ),
  ],
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/accordion': {
          items: [
            { key: 'overview', title: 'Overview', '@block/text': 'This is the overview panel' },
            { key: 'details', title: 'Details', '@block/text': 'Detailed information here' },
            { key: 'settings', title: 'Settings', '@block/text': 'Settings panel content' },
          ],
        },
      }}
    />
  ),
});

export const ImplicitKeys = meta.story({
  name: 'Implicit keys',
  render: () => (
    <ElementStory
      block={{
        '@block/accordion': {
          items: [
            { title: 'First', '@block/text': 'Key defaults to the array index' },
            { title: 'Second', '@block/text': 'No explicit key needed' },
          ],
        },
      }}
    />
  ),
});

export const RecordForm = meta.story({
  name: 'Record form',
  render: () => (
    <ElementStory
      block={{
        '@block/accordion': {
          items: {
            general: { title: 'General', '@block/text': 'General settings' },
            advanced: { title: 'Advanced', '@block/text': 'Advanced options' },
          },
        },
      }}
    />
  ),
});

export const SingleOpen = meta.story({
  name: 'Single open',
  render: () => (
    <ElementStory
      block={{
        '@block/accordion': {
          multiple: false,
          items: [
            { key: 'first', title: 'First', '@block/text': 'Only one panel open at a time' },
            { key: 'second', title: 'Second', '@block/text': 'Opening this closes the first' },
          ],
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
        '@block/accordion': {
          items: [
            {
              key: 'list',
              title: 'List',
              '@block/stack': {
                direction: 'column',
                items: [
                  { '@block/text': 'Item 1' },
                  { '@block/text': 'Item 2' },
                  { '@block/text': 'Item 3' },
                ],
              },
            },
            {
              key: 'info',
              title: 'Info',
              '@block/stack': {
                direction: 'column',
                items: [
                  { '@block/text': { text: 'Title', size: 'lg' } },
                  { '@block/text': { text: 'Description text', color: 'muted' } },
                ],
              },
            },
          ],
        },
      }}
    />
  ),
});

export const HeaderSlots = meta.story({
  name: 'Block titles, asides, and open',
  render: () => (
    <ElementStory
      block={{
        '@block/accordion': {
          items: [
            {
              key: 'create',
              title: { text: 'column · StatusCode', icon: 'columns-3' },
              aside: { '@block/text': { text: '3 queries', size: 'xs', color: 'muted' } },
              '@block/text': 'Open by default',
            },
            {
              key: 'enable',
              title: 'Enable rollup requests',
              aside: { '@block/badge': { title: '42%', color: 'success' } },
              open: false,
              '@block/text': 'Closed until opened',
            },
          ],
        },
      }}
    />
  ),
});
