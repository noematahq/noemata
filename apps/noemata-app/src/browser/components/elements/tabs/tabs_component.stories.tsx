import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/tabs',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/tabs': {
          tabs: {
            items: {
              overview: { title: 'Overview', '@block/text': 'This is the overview panel' },
              details: { title: 'Details', '@block/text': 'Detailed information here' },
              settings: { title: 'Settings', '@block/text': 'Settings panel content' },
            },
          },
        },
      }}
    />
  ),
});

export const ExpressionTitles = meta.story({
  name: 'Expression titles',
  render: () => (
    <ElementStory
      block={{
        '@block/tabs': {
          tabs: {
            items: {
              dynamic: {
                title: { '@expr/literal': 'Dynamic Tab' },
                '@block/text': 'Content with dynamic title',
              },
              static: { title: 'Static Tab', '@block/text': 'Content with static title' },
            },
          },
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
        '@block/tabs': {
          tabs: {
            items: {
              list: {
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
              info: {
                title: 'Info',
                '@block/stack': {
                  direction: 'column',
                  items: [
                    { '@block/text': { text: 'Title', size: 'lg' } },
                    { '@block/text': { text: 'Description text', color: 'muted' } },
                  ],
                },
              },
            },
          },
        },
      }}
    />
  ),
});

export const SingleTab = meta.story({
  name: 'Single tab',
  render: () => (
    <ElementStory
      block={{
        '@block/tabs': {
          tabs: {
            items: { only: { title: 'Only Tab', '@block/text': 'Single tab content' } },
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
        '@block/tabs': {
          tabs: {
            // Literal `selected` → the tab is pinned and the triggers are inert.
            selected: 'details',
            items: {
              overview: { title: 'Overview', '@block/text': 'Overview panel' },
              details: { title: 'Details', '@block/text': 'Pinned to Details (read-only)' },
            },
          },
        },
      }}
    />
  ),
});

const NAV_STRIP: Block = {
  '@block/tabs': {
    links: {
      items: [
        { route: { route: 'ops', title: 'Overview' } },
        { route: { route: 'ops/cpu', title: 'CPU' } },
        { route: { route: 'ops/memory', title: 'Memory' } },
      ],
      '@block/text': 'The slot the current route renders into',
    },
  },
};

export const Navigating = meta.story({
  name: 'Navigating (links)',
  // Which trigger marks depends on the frame being rendered, which a story has
  // no way to stand up — so none of them do here.
  render: () => <ElementStory block={NAV_STRIP} />,
});

export const NavigatingShorthand = meta.story({
  name: 'Navigating: bare-id shorthand',
  render: () => (
    <ElementStory
      block={{
        '@block/tabs': {
          links: {
            items: [{ route: 'ops' }, { route: 'ops/cpu' }],
            '@block/text': 'Titles fall back to the ids',
          },
        },
      }}
    />
  ),
});

export const NavigatingEmptyTarget = meta.story({
  name: 'Navigating: empty target is inert',
  render: () => (
    <ElementStory
      block={{
        '@block/tabs': {
          links: {
            items: [
              { route: { route: 'ops', title: 'Overview' } },
              {
                route: {
                  route: '@opentelemetry/services/{ServiceName}',
                  params: { ServiceName: { '@expr/literal': '' } },
                  title: 'Service',
                },
              },
            ],
            '@block/text': 'Slot content',
          },
        },
      }}
    />
  ),
});
