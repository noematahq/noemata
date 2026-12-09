import { preview } from '@noemata/stories/.storybook/preview.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { createDummyFrameRuntime } from '../testing/dummy_frame_runtime.ts';
import { HeightMatrix } from '../testing/height_frame.tsx';

// Wrapped in `@block/filter_context` so the filter-bar side has a scope
// to read/write (without it the bar renders empty and adds no-op).
const queryBarBlock: Block = {
  '@block/context': {
    extend: {
      [TIMERANGE_CONTEXT_KEY]: {
        '@expr/state': {
          defaults: {
            '@expr/timerange': {
              from: { value: -15, unit: 'minutes' },
              label: 'Last 15 minutes',
            },
          },
        },
      },
    },
    '@block/filter_context': {
      '@block/query_bar': {
        timerange: { '@expr/context_state': '_timerange' },
      },
    },
  },
};

const meta = preview.meta({
  title: '@block/query_bar',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => <ElementStory frameRuntime={createDummyFrameRuntime()} block={queryBarBlock} />,
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  parameters: { layout: 'fullscreen' },
  render: () => (
    // A query bar is a content-sized control row: it stays its natural height
    // and top-aligns in a taller fixed cell rather than stretching.
    <HeightMatrix
      render={() => <ElementStory frameRuntime={createDummyFrameRuntime()} block={queryBarBlock} />}
      heights={[96, 160]}
    />
  ),
});
