import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/tooltip',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const InfoIcon = meta.story({
  name: 'Info icon (no child)',
  render: () => (
    <ElementStory
      block={{
        '@block/row': [
          { '@block/text': 'Heap headroom' },
          {
            '@block/tooltip': {
              content: 'The smallest share of the V8 heap limit still free on any server.',
            },
          },
        ],
      }}
    />
  ),
});

export const Badge = meta.story({
  name: 'Badge',
  render: () => (
    <ElementStory
      block={{
        '@block/tooltip': {
          content: 'Derived from firing alerts and open recommendations for this domain.',
          '@block/badge': { title: '2 firing · 8 rec', color: 'warning', variant: 'status' },
        },
      }}
    />
  ),
});

export const Progress = meta.story({
  name: 'Progress bar',
  render: () => (
    <ElementStory
      block={{
        '@block/tooltip': {
          content: 'Share of disk space used on the fullest ClickHouse disk.',
          block: { '@block/progress': { size: 'sm', prepend: 'Disk used', value: 0.62 } },
        },
      }}
    />
  ),
});

export const EmptyContent = meta.story({
  name: 'Empty content (no tooltip)',
  render: () => (
    <ElementStory
      block={{
        '@block/tooltip': {
          content: '',
          '@block/text': 'An empty content renders the child alone.',
        },
      }}
    />
  ),
});
