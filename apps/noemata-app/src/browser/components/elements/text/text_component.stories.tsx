import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/text',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => <ElementStory block={{ '@block/text': 'Hello world' }} />,
});

export const AllSizes = meta.story({
  name: 'All sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          items: (['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => ({
            '@block/text': { text: `Size: ${size}`, size },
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
        '@block/stack': {
          direction: 'column',
          items: (['default', 'muted', 'inverted', 'error', 'warning', 'success'] as const).map(
            (color) => ({
              '@block/text': { text: `Color: ${color}`, color },
            }),
          ),
        },
      }}
    />
  ),
});

export const Combined = meta.story({
  name: 'Combined size + color',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          items: [
            { '@block/text': { text: 'Large error', size: 'lg', color: 'error' } },
            { '@block/text': { text: 'Small muted', size: 'sm', color: 'muted' } },
            { '@block/text': { text: 'XL success', size: 'xl', color: 'success' } },
          ],
        },
      }}
    />
  ),
});

/**
 * A caption whose numbers carry weight and tone while the connecting words stay
 * muted. The block's `color` applies to every span that sets none of its own.
 */
export const Spans = meta.story({
  name: 'Spans',
  render: () => (
    <ElementStory
      block={{
        '@block/text': {
          size: 'sm',
          color: 'muted',
          text: [
            { text: 0.25, format: { currency: 'USD' }, weight: 'bold', color: 'default' },
            ' / day of ClickHouse CPU · ',
            { text: 0.75, format: 'percent', weight: 'bold', color: 'warning' },
            ' of all queries · ',
            { text: 94, weight: 'bold', color: 'error' },
            ' pending',
          ],
        },
      }}
    />
  ),
});

export const EmptyText = meta.story({
  name: 'Empty text',
  render: () => <ElementStory block={{ '@block/text': '' }} />,
});

export const LongText = meta.story({
  name: 'Long text',
  render: () => (
    <div style={{ maxWidth: 300 }}>
      <ElementStory
        block={{
          '@block/text':
            'This is a very long text that should wrap across multiple lines to demonstrate how the text component handles overflow in constrained widths.',
        }}
      />
    </div>
  ),
});

/**
 * A small text as a panel title takes its own size's line height, so the
 * header is only as tall as the label, beside a default `md` title.
 */
export const SmallPanelTitle = meta.story({
  name: 'Small text as a panel title',
  render: () => (
    <div style={{ width: 320 }}>
      <ElementStory
        block={{
          '@block/column': {
            gap: 'md',
            items: [
              {
                '@block/panel': {
                  title: { text: 'Page load p75', size: 'xs', color: 'muted' },
                  height: 'auto',
                  '@block/text': { text: '453ms', size: 'xl' },
                },
              },
              {
                '@block/panel': {
                  title: 'Page load p75',
                  height: 'auto',
                  '@block/text': { text: '453ms', size: 'xl' },
                },
              },
            ],
          },
        }}
      />
    </div>
  ),
});

/**
 * Paths, refs, and JSON strings with no spaces wrap inside their container. In
 * a row, `width: 'fill'` gives the text the space left by the badge.
 */
export const UnbrokenText = meta.story({
  name: 'Long unbroken text',
  render: () => (
    <div style={{ width: 420 }}>
      <ElementStory
        block={{
          '@block/column': {
            gap: 'md',
            items: [
              {
                '@block/text':
                  '@frames/@noemata/detectors.workflows.json#ingestion_stopped_traces/overrides/thresholds',
              },
              {
                '@block/row': {
                  gap: 'sm',
                  items: [
                    { '@block/badge': { title: 'succeeded', color: 'success' } },
                    {
                      '@block/text': {
                        text: '{"enabled":["@frames/@noemata/detectors.workflows.json#ingestion_stopped_traces"]}',
                        size: 'sm',
                        width: 'fill',
                      },
                    },
                  ],
                },
              },
            ],
          },
        }}
      />
    </div>
  ),
});

/** Text fits its content and can show an icon before or after the words. */
export const BoxAndIcon = meta.story({
  name: 'Box and icon',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'md',
          width: '100c',
          items: [
            { '@block/text': { text: 'Before', icon: 'server' } },
            {
              '@block/text': {
                text: 'After, in its own color',
                size: 'md',
                icon: { icon_type: 'arrow-right', position: 'after', color: 'muted' },
              },
            },
            {
              '@block/text': {
                text: 'Tinted box that hugs its text',
                padding: 'sm',
                background_color: 'warning',
                border: true,
              },
            },
            {
              '@block/text': {
                text: 'A long line that wraps by default because white_space is inherited from the parent',
              },
            },
            {
              '@block/text': {
                text: 'A long line on one row that ends in an ellipsis when it reaches max_width',
                white_space: 'nowrap',
                max_width: '60c',
              },
            },
            {
              '@block/text': {
                text: 'A long line on one row keeps its trailing icon and its description visible',
                white_space: 'nowrap',
                max_width: '60c',
                icon: { icon_type: 'arrow-right', position: 'after' },
                description: 'The label ends in an ellipsis, and the icons stay outside it.',
              },
            },
            {
              '@block/text': {
                text: 'A long line on one row that is clipped when it reaches max_width',
                white_space: 'nowrap',
                text_overflow: 'clip',
                max_width: '60c',
              },
            },
          ],
        },
      }}
    />
  ),
});
