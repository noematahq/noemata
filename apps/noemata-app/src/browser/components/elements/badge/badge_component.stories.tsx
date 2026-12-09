import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/badge',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

const COLORS = ['default', 'muted', 'inverted', 'error', 'warning', 'success', 'info'] as const;

export const Default = meta.story({
  name: 'Default',
  render: () => <ElementStory block={{ '@block/badge': 'Status' }} />,
});

export const AllColors = meta.story({
  name: 'All colors',
  render: () => (
    <ElementStory
      block={{
        '@block/row': COLORS.map((color) => ({
          '@block/badge': { title: color, color },
        })),
      }}
    />
  ),
});

export const Outline = meta.story({
  name: 'Outline',
  render: () => (
    <ElementStory
      block={{
        '@block/row': COLORS.map((color) => ({
          '@block/badge': { title: color, color, variant: 'outline' },
        })),
      }}
    />
  ),
});

export const Status = meta.story({
  name: 'Status',
  render: () => (
    <ElementStory
      block={{
        '@block/row': COLORS.map((color) => ({
          '@block/badge': { title: color, color, variant: 'status' },
        })),
      }}
    />
  ),
});

export const Level = meta.story({
  name: 'Level',
  render: () => (
    <ElementStory
      block={{
        '@block/row': COLORS.map((color) => ({
          '@block/badge': { title: color, color, variant: 'level' },
        })),
      }}
    />
  ),
});

export const WithIcon = meta.story({
  name: 'With icon',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'sm',
          items: (['default', 'outline', 'status', 'level'] as const).map((variant) => ({
            '@block/row': COLORS.map((color) => ({
              '@block/badge': { title: color, color, variant, icon_type: 'bell' },
            })),
          })),
        },
      }}
    />
  ),
});

export const WithExpression = meta.story({
  name: 'With expression',
  render: () => (
    <ElementStory
      block={{
        '@block/badge': { title: { '@expr/literal': 'Compiled' }, color: 'success' },
      }}
    />
  ),
});

export const EmptyTitle = meta.story({
  name: 'Empty title',
  render: () => <ElementStory block={{ '@block/badge': '' }} />,
});
