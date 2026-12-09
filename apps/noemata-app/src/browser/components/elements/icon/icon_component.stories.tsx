import { preview } from '@noemata/stories/.storybook/preview.ts';
import { LANGUAGE_ICON_NAMES } from '../util/language_icon_names.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/icon',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => <ElementStory block={{ '@block/icon': 'folder' }} />,
});

export const AllSizes = meta.story({
  name: 'All sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/row': (['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => ({
          '@block/icon': { icon_type: 'chevron-right', size },
        })),
      }}
    />
  ),
});

export const AllColors = meta.story({
  name: 'All colors',
  render: () => (
    <ElementStory
      block={{
        '@block/row': (
          ['default', 'muted', 'inverted', 'error', 'warning', 'success'] as const
        ).map((color) => ({
          '@block/icon': { icon_type: 'circle', size: 'lg', color },
        })),
      }}
    />
  ),
});

export const WithExpression = meta.story({
  name: 'With expression',
  render: () => (
    <ElementStory
      block={{
        '@block/icon': { icon_type: { '@expr/literal': 'triangle-alert' }, size: 'lg' },
      }}
    />
  ),
});

export const UnknownIcon = meta.story({
  name: 'Unknown icon',
  render: () => <ElementStory block={{ '@block/icon': 'this-does-not-exist' }} />,
});

/** An expressible `icon_type` resolves to `''` for rows with nothing to mark. */
export const EmptyIcon = meta.story({
  name: 'Empty icon',
  render: () => <ElementStory block={{ '@block/icon': { icon_type: '' } }} />,
});

export const Languages = meta.story({
  name: 'Languages',
  render: () => (
    <ElementStory
      block={{
        '@block/row': LANGUAGE_ICON_NAMES.map((name) => ({
          '@block/icon': { icon_type: name, size: 'xl' },
        })),
      }}
    />
  ),
});
