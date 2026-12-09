import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { BlockDrawerTriggerable } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import { ElementStory } from '../testing/element_story.tsx';

const DEMO_CLICK: BlockDrawerTriggerable = {
  '@block/drawer': { title: 'Demo', '@block/text': 'Demo body' },
};

const meta = preview.meta({
  title: '@block/banner',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

const COLORS = ['default', 'muted', 'inverted', 'error', 'warning', 'success', 'info'] as const;

const ICONS = {
  default: 'info',
  muted: 'info',
  inverted: 'info',
  error: 'circle-x',
  warning: 'triangle-alert',
  success: 'circle-check',
  info: 'info',
} as const;

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': {
          color: 'warning',
          icon: 'triangle-alert',
          '@block/md': 'Two workflows are **paused**. Resume them from the workflows page.',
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
          items: COLORS.map((color) => ({
            '@block/banner': {
              color,
              icon: ICONS[color],
              '@block/text': `A ${color} banner with a text body.`,
            },
          })),
        },
      }}
    />
  ),
});

export const WithoutIcon = meta.story({
  name: 'Without icon',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': { color: 'info', block: { '@block/text': 'No icon, body under block.' } },
      }}
    />
  ),
});

export const WithActions = meta.story({
  name: 'With actions beside the body',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': {
          color: 'warning',
          icon: 'triangle-alert',
          actions: {
            '@block/row': {
              gap: 'sm',
              items: [
                { '@block/button': { title: 'Dismiss', click: DEMO_CLICK } },
                { '@block/button': { title: 'Resume', variant: 'primary', click: DEMO_CLICK } },
              ],
            },
          },
          '@block/text': 'Two workflows are paused.',
        },
      }}
    />
  ),
});

export const WithActionsBelow = meta.story({
  name: 'With actions below the body',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': {
          color: 'info',
          icon: 'info',
          actions: {
            block: { '@block/button': { title: 'Connect', variant: 'primary', click: DEMO_CLICK } },
            align: 'bottom',
          },
          '@block/md':
            'No connector is configured. Connect a ClickHouse instance to start **publishing** frames and running workflows against your own data.',
        },
      }}
    />
  ),
});

export const WithTitle = meta.story({
  name: 'With a title',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': {
          color: 'error',
          icon: 'circle-x',
          title: 'Collector stopped reporting',
          actions: {
            '@block/row': {
              gap: 'sm',
              items: [
                { '@block/button': { title: 'Dismiss', click: DEMO_CLICK } },
                { '@block/button': { title: 'Open logs', variant: 'primary', click: DEMO_CLICK } },
              ],
            },
          },
          '@block/text': 'The otelcol pod has not sent data in 14 minutes.',
        },
      }}
    />
  ),
});

export const InvertedWithActions = meta.story({
  name: 'Inverted with actions',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': {
          color: 'inverted',
          icon: 'sparkles',
          title: { text: 'New', weight: 'bold' },
          actions: {
            '@block/row': {
              gap: 'sm',
              items: [
                { '@block/button': { title: 'Later', click: DEMO_CLICK } },
                { '@block/button': { title: 'Try it', variant: 'primary', click: DEMO_CLICK } },
              ],
            },
          },
          '@block/text': 'Banners can carry actions.',
        },
      }}
    />
  ),
});

export const LongMarkdownBody = meta.story({
  name: 'Long Markdown body',
  render: () => (
    <ElementStory
      block={{
        '@block/banner': {
          color: 'error',
          icon: 'circle-x',
          '@block/md': {
            size: 'sm',
            text: [
              'The collector has not reported in **14 minutes**.',
              '',
              '- Check the `otelcol` pod in the `noemata-otel-demo` namespace.',
              '- Restart it with `kubectl rollout restart deployment/otelcol`.',
            ].join('\n'),
          },
        },
      }}
    />
  ),
});
