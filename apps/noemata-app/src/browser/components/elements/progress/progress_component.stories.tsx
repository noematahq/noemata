import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/progress',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <div style={{ width: 300 }}>
      <ElementStory block={{ '@block/progress': { value: 0.6 } }} />
    </div>
  ),
});

export const AllSizes = meta.story({
  name: 'All sizes',
  render: () => (
    <div style={{ width: 300 }}>
      <ElementStory
        block={{
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: (['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => ({
              '@block/progress': { value: 0.5, size },
            })),
          },
        }}
      />
    </div>
  ),
});

export const AllColors = meta.story({
  name: 'All colors',
  render: () => (
    <div style={{ width: 300 }}>
      <ElementStory
        block={{
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: (['default', 'success', 'warning', 'error', 'info'] as const).map((color) => ({
              '@block/progress': { value: 0.7, color },
            })),
          },
        }}
      />
    </div>
  ),
});

export const WithLabels = meta.story({
  name: 'With labels',
  render: () => (
    <div style={{ width: 300 }}>
      <ElementStory
        block={{
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              { '@block/progress': { value: 0.3, prepend: 'CPU', append: '30%' } },
              { '@block/progress': { value: 0.7, color: 'warning', append: '7 / 10' } },
              { '@block/progress': { value: 0.95, color: 'error', prepend: 'Disk' } },
              {
                '@block/progress': { value: 0.5, size: 'xs', prepend: '0', append: '50 / 100' },
              },
              {
                '@block/progress': { value: 0.5, size: 'xl', prepend: '0', append: '50 / 100' },
              },
            ],
          },
        }}
      />
    </div>
  ),
});

export const ZeroValue = meta.story({
  name: 'Zero value',
  render: () => (
    <div style={{ width: 300 }}>
      <ElementStory block={{ '@block/progress': { value: 0 } }} />
    </div>
  ),
});

export const FullValue = meta.story({
  name: 'Full value',
  render: () => (
    <div style={{ width: 300 }}>
      <ElementStory block={{ '@block/progress': { value: 1, color: 'success' } }} />
    </div>
  ),
});

export const NarrowLabels = meta.story({
  name: 'Labels wider than the space',
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {[120, 200, 320].map((width) => (
        <div key={width} style={{ width }}>
          <ElementStory
            block={{
              '@block/progress': {
                value: 0.6,
                size: 'sm',
                prepend: 'Failing workflows',
                append: '12 of 277',
              },
            }}
          />
        </div>
      ))}
    </div>
  ),
});
