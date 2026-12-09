import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/link',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/link': {
          to: { url: 'https://example.com', text: 'Click here' },
        },
      }}
    />
  ),
});

export const FrameTarget = meta.story({
  name: 'Frame target',
  render: () => (
    <ElementStory
      block={{
        '@block/link': {
          route: { route: 'dashboard', text: 'Go to dashboard' },
        },
      }}
    />
  ),
});

export const FrameIdTarget = meta.story({
  name: 'Frame ID target',
  // The concrete, already-encoded id — what a copied block or a notebook
  // `frame` fence holds. Resolved verbatim.
  render: () => (
    <ElementStory
      block={{
        '@block/link': {
          frame_id: { frame_id: 'services/checkout', text: 'Checkout' },
        },
      }}
    />
  ),
});

export const WithQuery = meta.story({
  name: 'URL with query params',
  render: () => (
    <ElementStory
      block={{
        '@block/link': {
          to: {
            url: 'https://example.com/search',
            query: { q: 'traces', page: '2' },
            text: 'Search traces',
          },
        },
      }}
    />
  ),
});

export const WithStyledChild = meta.story({
  name: 'With styled child',
  render: () => (
    <ElementStory
      block={{
        '@block/link': {
          to: {
            url: '/about',
            text: 'About us',
            size: 'lg',
            color: 'success',
          },
        },
      }}
    />
  ),
});

export const EmptyText = meta.story({
  name: 'Empty text',
  render: () => (
    <ElementStory
      block={{
        '@block/link': { to: { url: '#', text: '' } },
      }}
    />
  ),
});

export const ButtonDisplay = meta.story({
  name: 'Button display',
  render: () => (
    <ElementStory
      block={{
        '@block/link': {
          to: {
            url: 'https://example.com',
            display: 'button',
            text: 'Open dashboard',
          },
        },
      }}
    />
  ),
});

/** A link beside a button. Both are 28px tall, so the underline meets the button's bottom edge. */
export const BesideButton = meta.story({
  name: 'Beside a button',
  render: () => (
    <ElementStory
      block={{
        '@block/row': {
          gap: 'md',
          items: [
            {
              '@block/button': {
                title: 'Run now',
                click: { '@block/drawer': { title: 'Run now', '@block/text': 'Running' } },
              },
            },
            { '@block/link': { to: { url: '/workspace/publish', text: 'Publish' } } },
            {
              '@block/link': {
                to: { url: 'https://clickhouse.com/docs', text: 'ClickHouse docs' },
              },
            },
          ],
        },
      }}
    />
  ),
});

/** Links and buttons at each size. Each link is as tall as the button beside it. */
export const Sizes = meta.story({
  name: 'Sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'md',
          items: (['xs', 'sm', 'md', 'lg'] as const).map((size) => ({
            '@block/row': {
              gap: 'md',
              items: [
                {
                  '@block/button': {
                    title: `Button ${size}`,
                    size,
                    click: { '@block/drawer': { title: 'Run now', '@block/text': 'Running' } },
                  },
                },
                {
                  '@block/link': { to: { url: '/workspace', size, text: `Link ${size}` } },
                },
                {
                  '@block/link': {
                    to: {
                      url: '/workspace',
                      size,
                      display: 'button',
                      text: 'Button link',
                    },
                  },
                },
              ],
            },
          })),
        },
      }}
    />
  ),
});

export const EmptyTarget = meta.story({
  name: 'Empty target renders plain children',
  render: () => (
    <ElementStory
      block={{
        '@block/link': { to: { url: '', text: 'No PR recorded' } },
      }}
    />
  ),
});

/**
 * `@block/link` beside Markdown links. Standalone links have side padding and
 * end with a chevron, or an external-link icon for an external URL. Markdown
 * links share the color and bottom border without padding; external ones end
 * with the external-link icon. The paragraph's line height is unchanged.
 */
export const BlockAndProseLinks = meta.story({
  name: 'Block and prose links',
  parameters: { layout: 'padded' },
  render: () => (
    <Box maxW="xl">
      <ElementStory
        block={{
          '@block/column': {
            gap: 'md',
            items: [
              {
                '@block/row': {
                  gap: 'md',
                  items: [
                    {
                      '@block/link': {
                        to: { url: '/workspace/publish', text: 'Publish' },
                      },
                    },
                    {
                      '@block/link': {
                        to: {
                          url: 'https://clickhouse.com/docs',
                          text: 'ClickHouse docs',
                        },
                      },
                    },
                  ],
                },
              },
              {
                '@block/md':
                  'Local workflows apply at the next tick. Shared workflows apply when you [publish your draft](/workspace/publish), and the [ClickHouse docs](https://clickhouse.com/docs) explain how TTLs drop parts. The links keep the paragraph line height, so the lines below stay evenly spaced across a second and third line of text.',
              },
            ],
          },
        }}
      />
    </Box>
  ),
});

/** Links in a column keep the width of their text. */
export const InColumn = meta.story({
  name: 'In a column',
  parameters: { layout: 'padded' },
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'sm',
          items: [
            { '@block/link': { to: { url: '/workspace/publish', text: 'Publish' } } },
            {
              '@block/link': {
                to: {
                  url: 'https://example.com',
                  display: 'button',
                  text: 'Open dashboard',
                },
              },
            },
          ],
        },
      }}
    />
  ),
});
