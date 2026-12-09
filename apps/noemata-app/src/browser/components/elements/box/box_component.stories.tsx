import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/box',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory block={{ '@block/box': { '@block/text': 'Content inside a box' } }} />
  ),
});

export const WithFill = meta.story({
  name: 'With fill',
  render: () => (
    <ElementStory
      block={{
        '@block/row': [
          { '@block/box': { width: 'fill', '@block/text': 'Fills remaining width' } },
          { '@block/box': { '@block/text': 'Natural width' } },
        ],
      }}
    />
  ),
});

const BACKGROUND_COLORS = [
  'default',
  'muted',
  'inverted',
  'error',
  'warning',
  'success',
  'info',
] as const;

export const AllBackgroundColors = meta.story({
  name: 'All background colors',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'sm',
          items: BACKGROUND_COLORS.map((color) => ({
            '@block/box': {
              padding: 'md',
              background_color: color,
              '@block/text': `background_color: ${color}`,
            },
          })),
        },
      }}
    />
  ),
});

export const AllColors = meta.story({
  name: 'All colors',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'sm',
          items: (['default', 'muted', 'error', 'warning', 'success'] as const).map((color) => ({
            '@block/box': { padding: 'sm', color, '@block/text': `color: ${color}` },
          })),
        },
      }}
    />
  ),
});

export const TintedRow = meta.story({
  name: 'Tinted row',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'xs',
          items: [
            {
              '@block/row': {
                padding: 'sm',
                background_color: 'warning',
                justify_content: 'space-between',
                width: '120c',
                items: [
                  { '@block/text': 'checkout' },
                  { '@block/badge': { title: '2 firing', color: 'warning' } },
                ],
              },
            },
            {
              '@block/row': {
                padding: 'sm',
                background_color: 'muted',
                justify_content: 'space-between',
                width: '120c',
                items: [{ '@block/text': 'frontend' }, { '@block/badge': 'ok' }],
              },
            },
          ],
        },
      }}
    />
  ),
});

export const BorderedWithContent = meta.story({
  name: 'Bordered, with a button and Markdown code',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'sm',
          items: (['info', 'error', 'inverted'] as const).map((background_color): Block => ({
            '@block/box': {
              background_color,
              border: true,
              padding: 'md',
              '@block/row': {
                gap: 'sm',
                align_items: 'center',
                justify_content: 'space-between',
                items: [
                  { '@block/md': `Restart \`otelcol\` on a **${background_color}** box.` },
                  {
                    '@block/button': {
                      title: 'Restart',
                      variant: 'primary',
                      click: { '@block/drawer': { title: 'Restart', '@block/text': 'Restart' } },
                    },
                  },
                ],
              },
            },
          })),
        },
      }}
    />
  ),
});

/** `max_height` with `overflow: "fade"` fades long content and leaves short content alone. */
export const MaxHeightFade = meta.story({
  name: 'Max height with fade',
  render: () => (
    <ElementStory
      block={{
        '@block/row': {
          gap: 'md',
          items: [
            {
              '@block/box': {
                max_width: '60c',
                max_height: '16r',
                overflow: 'fade',
                '@block/text': 'A short description.',
              },
            },
            {
              '@block/box': {
                max_width: '60c',
                max_height: '16r',
                overflow: 'fade',
                '@block/text':
                  'A long description that wraps across several lines, so the box reaches its largest height and fades out the bottom edge of the text that it clips.',
              },
            },
          ],
        },
      }}
    />
  ),
});
