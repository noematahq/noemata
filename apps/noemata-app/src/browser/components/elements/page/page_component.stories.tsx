import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/page',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/page': {
          title: 'Dashboard',
          '@block/text': 'Page body content',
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
        '@block/page': {
          '@block/text': 'Body only — no title rendered',
        },
      }}
    />
  ),
});

export const CustomPadding = meta.story({
  name: 'Custom padding',
  render: () => (
    <ElementStory
      block={{
        '@block/page': {
          padding: 'xl',
          title: 'Hosts',
          '@block/text': 'Page with xl padding',
        },
      }}
    />
  ),
});

export const ExpressionTitle = meta.story({
  name: 'Expression title',
  render: () => (
    <ElementStory
      block={{
        '@block/page': {
          title: { '@expr/literal': 'Dynamic Title' },
          '@block/text': 'Content with a dynamic title',
        },
      }}
    />
  ),
});

export const EmptyTitle = meta.story({
  name: 'Empty title',
  render: () => (
    <ElementStory
      block={{
        '@block/page': {
          title: '',
          '@block/text': 'Empty title resolves to no title',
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
        '@block/page': {
          title: 'Overview',
          '@block/column': [
            { '@block/text': { text: 'Line 1', size: 'lg' } },
            { '@block/text': { text: 'Line 2', color: 'muted' } },
            { '@block/panel': { title: 'Panel', '@block/text': 'Panel body' } },
          ],
        },
      }}
    />
  ),
});
