import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/stack',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Column = meta.story({
  name: 'Column',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          items: [
            { '@block/text': 'First item' },
            { '@block/text': 'Second item' },
            { '@block/text': 'Third item' },
          ],
        },
      }}
    />
  ),
});

export const Row = meta.story({
  name: 'Row',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'row',
          items: [
            { '@block/text': 'Left' },
            { '@block/text': 'Center' },
            { '@block/text': 'Right' },
          ],
        },
      }}
    />
  ),
});

export const AllGaps = meta.story({
  name: 'All gap sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          gap: 'lg',
          items: (['none', 'xs', 'sm', 'md', 'lg', 'xl'] as const).map((gap) => ({
            '@block/stack': {
              direction: 'row',
              gap,
              items: [
                { '@block/text': `gap: ${gap}` },
                { '@block/text': '·' },
                { '@block/text': '·' },
                { '@block/text': '·' },
              ],
            },
          })),
        },
      }}
    />
  ),
});

export const Nested = meta.story({
  name: 'Nested',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          items: [
            { '@block/text': { text: 'Header', size: 'lg' } },
            {
              '@block/stack': {
                direction: 'row',
                items: [
                  {
                    '@block/stack': {
                      direction: 'column',
                      items: [
                        { '@block/text': { text: 'Left column', color: 'muted' } },
                        { '@block/text': 'Item A' },
                        { '@block/text': 'Item B' },
                      ],
                    },
                  },
                  {
                    '@block/stack': {
                      direction: 'column',
                      items: [
                        { '@block/text': { text: 'Right column', color: 'muted' } },
                        { '@block/text': 'Item C' },
                        { '@block/text': 'Item D' },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
      }}
    />
  ),
});

export const Empty = meta.story({
  name: 'Empty children',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          items: [],
        },
      }}
    />
  ),
});

export const Divider = meta.story({
  name: 'Divider',
  render: () => (
    <ElementStory
      block={{
        '@block/row': {
          gap: 'xl',
          align_items: 'start',
          items: [
            {
              '@block/column': {
                gap: 'sm',
                divider: true,
                items: [
                  { '@block/text': 'First item' },
                  // Renders nothing, so it draws no rule of its own.
                  { '@block/fragment': null },
                  { '@block/text': 'Second item' },
                  { '@block/text': 'Third item' },
                ],
              },
            },
            {
              '@block/column': {
                gap: 'sm',
                divider: true,
                height: '40r',
                justify_content: 'space-between',
                items: [
                  { '@block/text': 'Space between' },
                  { '@block/text': 'Second item' },
                  { '@block/text': 'Third item' },
                ],
              },
            },
            {
              '@block/row': {
                gap: 'sm',
                divider: true,
                items: [
                  { '@block/text': 'Left' },
                  { '@block/text': 'Center' },
                  { '@block/text': 'Right' },
                ],
              },
            },
          ],
        },
      }}
    />
  ),
});

export const ProgressRows = meta.story({
  name: 'Progress rows share columns',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'sm',
          width: '120c',
          items: [
            { '@block/text': { text: 'Storage', weight: 'semibold' } },
            { '@block/progress': { value: 0.68, size: 'sm', prepend: 'Disk', append: '68% used' } },
            {
              '@block/progress': {
                value: 0.12,
                size: 'sm',
                prepend: 'File store',
                append: '1.2 GiB',
              },
            },
            { '@block/progress': { value: 0.95, size: 'sm', color: 'error', append: '95%' } },
            { '@block/text': { text: "Rows sit on the stack's three columns.", color: 'muted' } },
          ],
        },
      }}
    />
  ),
});
