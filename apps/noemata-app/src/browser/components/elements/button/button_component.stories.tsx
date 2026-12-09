import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { BlockDrawerTriggerable } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import { ElementStory } from '../testing/element_story.tsx';

const DEMO_CLICK: BlockDrawerTriggerable = {
  '@block/drawer': { title: 'Demo', '@block/text': 'Demo body' },
};

const meta = preview.meta({
  title: '@element/button',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory block={{ '@block/button': { title: 'Click me', click: DEMO_CLICK } }} />
  ),
});

export const AllVariants = meta.story({
  name: 'All variants',
  render: () => (
    <ElementStory
      block={{
        '@block/row': [
          { '@block/button': { title: 'Save changes', variant: 'primary', click: DEMO_CLICK } },
          { '@block/button': { title: 'Cancel', variant: 'secondary', click: DEMO_CLICK } },
          { '@block/button': { title: 'Default (secondary)', click: DEMO_CLICK } },
        ],
      }}
    />
  ),
});

export const PrimaryWithIcon = meta.story({
  name: 'Primary with icon',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'Create workflow',
          variant: 'primary',
          icon: 'plus',
          click: DEMO_CLICK,
        },
      }}
    />
  ),
});

export const AllSizes = meta.story({
  name: 'All sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/row': (['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => ({
          '@block/button': { title: size, size, click: DEMO_CLICK },
        })),
      }}
    />
  ),
});

export const AllBackgrounds = meta.story({
  name: 'All backgrounds',
  render: () => (
    <ElementStory
      block={{
        '@block/row': (
          ['default', 'muted', 'inverted', 'error', 'warning', 'success', 'info'] as const
        ).map((background) => ({
          '@block/button': { title: background, background, click: DEMO_CLICK },
        })),
      }}
    />
  ),
});

export const WithIconStart = meta.story({
  name: 'With icon at start',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'New file',
          icon: { icon_type: 'plus', position: 'before' },
          click: DEMO_CLICK,
        },
      }}
    />
  ),
});

export const WithIconEnd = meta.story({
  name: 'With icon at end',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'Continue',
          icon: { icon_type: 'arrow-right', position: 'after' },
          click: DEMO_CLICK,
        },
      }}
    />
  ),
});

export const Disabled = meta.story({
  name: 'Disabled',
  render: () => (
    <ElementStory
      block={{
        '@block/button': { title: 'Cannot click', disabled: true, click: DEMO_CLICK },
      }}
    />
  ),
});

export const WithExpression = meta.story({
  name: 'With expression',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: { '@expr/literal': 'Compiled label' },
          background: 'success',
          click: DEMO_CLICK,
        },
      }}
    />
  ),
});

/** A button styled as a link, beside a filled button and a link of the same size. */
export const LinkVariant = meta.story({
  name: 'Link variant',
  render: () => (
    <ElementStory
      block={{
        '@block/row': {
          gap: 'md',
          items: [
            { '@block/button': { title: 'Filled', click: DEMO_CLICK } },
            { '@block/button': { title: 'Link button', variant: 'link', click: DEMO_CLICK } },
            {
              '@block/button': {
                title: 'Muted, with icon',
                variant: 'link',
                color: 'muted',
                icon: 'plus',
                click: DEMO_CLICK,
              },
            },
            { '@block/link': { to: { url: '/workspace', text: 'Link' } } },
          ],
        },
      }}
    />
  ),
});
