import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { createDummyFrameRuntime } from '../testing/dummy_frame_runtime.ts';

/**
 * Shared frame for every story — pins the bar to a reasonable width so
 * the expanding overlay and the popover have room to breathe.
 */
function BarFrame({ children }: { children: React.ReactNode }) {
  return (
    <Box width="720px" padding="lg">
      {children}
    </Box>
  );
}

const meta = preview.meta({
  title: '@block/filter_bar',
  parameters: { layout: 'centered' },
});

// Stories wrap the bar in `@block/filter_context` because it reads and
// writes the surrounding context (no wrap → renders empty, edits no-op).

export const Default = meta.story({
  name: 'Default (empty — plus button only)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime()}
        block={{ '@block/filter_context': { '@block/filter_bar': {} } }}
      />
    </BarFrame>
  ),
});

export const PredefinedFilters = meta.story({
  name: 'Predefined filters (seeded pills, one disabled)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime()}
        block={{
          '@block/filter_context': {
            '@block/filter_bar': {
              filters: [
                { expression: "service_name = 'checkout'", label: 'checkout only' },
                { expression: 'status_code >= 500', label: 'server errors' },
                { expression: 'duration_ms > 250', disabled: true },
              ],
            },
          },
        }}
      />
    </BarFrame>
  ),
});

export const DenseSize = meta.story({
  name: 'Dense (size: xs — 32px controls)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime()}
        block={{
          '@block/filter_context': {
            '@block/filter_bar': {
              size: 'xs',
              filters: [
                { expression: "service_name = 'checkout'", label: 'checkout only' },
                { expression: 'status_code >= 500', label: 'server errors' },
              ],
            },
          },
        }}
      />
    </BarFrame>
  ),
});

export const CustomPlaceholder = meta.story({
  name: 'Custom placeholder (open the input to see it)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime()}
        block={{
          '@block/filter_context': {
            '@block/filter_bar': { placeholder: 'Filter spans by service, status, …' },
          },
        }}
      />
    </BarFrame>
  ),
});
