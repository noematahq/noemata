import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@block/facet',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

const VALUES: Record<string, string[]> = {
  Model: [
    'claude-opus-4-8',
    'claude-sonnet-4-6',
    'claude-haiku-4-5',
    'gpt-5',
    'gemini-2.5-pro',
    'llama-4',
  ],
  User: ['ana@acme.io', 'ben@acme.io', 'cleo@acme.io'],
};

const frameRuntime = createMockFrameRuntime({
  metadata: {
    values: (async (opts: { field?: string; value?: string }) => {
      const all = VALUES[opts.field ?? ''] ?? [];
      const prefix = opts.value ?? '';
      return all.filter((value) => value.startsWith(prefix)).map((value) => ({ value }));
    }) as DBViewMetadata['values'],
  },
});

export const ListMode = meta.story({
  name: 'List mode',
  render: () => (
    <Box width="240px">
      <ElementStory frameRuntime={frameRuntime} block={{ '@block/facet': { field: 'Model' } }} />
    </Box>
  ),
});

export const Searchable = meta.story({
  name: 'Searchable',
  render: () => (
    <Box width="240px">
      <ElementStory
        frameRuntime={frameRuntime}
        block={{ '@block/facet': { field: 'Model', searchable: true } }}
      />
    </Box>
  ),
});

export const Capped = meta.story({
  name: 'Capped at limit',
  render: () => (
    <Box width="240px">
      <ElementStory
        frameRuntime={frameRuntime}
        block={{ '@block/facet': { field: 'Model', limit: 3 } }}
      />
    </Box>
  ),
});

export const Empty = meta.story({
  name: 'Empty',
  render: () => (
    <Box width="240px">
      <ElementStory frameRuntime={frameRuntime} block={{ '@block/facet': { field: 'Unknown' } }} />
    </Box>
  ),
});

export const InAccordion = meta.story({
  name: 'In an accordion',
  // `title: false` drops the facet's own header so the accordion trigger is the
  // only heading.
  render: () => (
    <Box width="240px">
      <ElementStory
        frameRuntime={frameRuntime}
        block={{
          '@block/accordion': {
            items: [
              { title: 'Model', '@block/facet': { field: 'Model', title: false } },
              {
                title: 'User',
                '@block/facet': { field: 'User', title: false, searchable: true },
              },
            ],
          },
        }}
      />
    </Box>
  ),
});

export const GroupedInSidebar = meta.story({
  name: 'Grouped in a sidebar',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <Box height="400px" display="flex">
        <Story />
      </Box>
    ),
  ],
  render: () => (
    <ElementStory
      frameRuntime={frameRuntime}
      block={{
        '@block/sidebar': {
          title: 'Filters',
          open: { '@expr/state': { defaults: true } },
          '@block/stack': {
            direction: 'column',
            gap: 'lg',
            items: [
              { '@block/facet': { field: 'Model' } },
              { '@block/facet': { field: 'User', searchable: true } },
            ],
          },
        },
      }}
    />
  ),
});
