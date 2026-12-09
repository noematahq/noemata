import { useState } from 'react';
import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { ElementOptionItem } from '@noemata/frames/shared/blocks/nodes/blocks/option/option_element.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { OptionComponent } from './option_component.tsx';

const meta = preview.meta({
  title: '@element/option',
  component: ElementStory,
  parameters: { layout: 'centered' },
  // The element fills its container (`width="full"`); give it a fixed-width box
  // so the story shows a stable width that doesn't grow with the selection.
  decorators: [
    (Story) => (
      <Box width="280px">
        <Story />
      </Box>
    ),
  ],
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': 'Alpha' } },
          '@block/option': {
            single: {
              options: [{ value: 'Alpha' }, { value: 'Beta' }, { value: 'Gamma' }],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const Searchable = meta.story({
  name: 'Searchable (client filter)',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': '' } },
          '@block/option': {
            single: {
              placeholder: 'Pick a service…',
              searchable: { placeholder: 'Search services…' },
              options: [
                { value: 'frontend' },
                { value: 'checkout' },
                { value: 'cart' },
                { value: 'currency' },
                { value: 'payment' },
                { value: 'shipping' },
              ],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const Clearable = meta.story({
  name: 'Clearable',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': 'Beta' } },
          '@block/option': {
            single: {
              clearable: true,
              options: [{ value: 'Alpha' }, { value: 'Beta' }, { value: 'Gamma' }],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const EmptyLabel = meta.story({
  name: 'Clearable with empty label',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': { defaults: [] } } },
          '@block/option': {
            multiple: {
              clearable: { empty_label: 'All services' },
              options: [{ value: 'frontend' }, { value: 'checkout' }, { value: 'cart' }],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const ValueAndTitle = meta.story({
  name: 'Value + display title',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': 'p50' } },
          '@block/option': {
            single: {
              options: [
                { value: 'p50', title: 'Median' },
                { value: 'p95', title: '95th percentile' },
                { value: 'p99', title: '99th percentile' },
              ],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const Icons = meta.story({
  name: 'Icons + titles',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': 'logs' } },
          '@block/option': {
            single: {
              options: [
                { value: 'traces', title: 'Traces', icon: 'waypoints' },
                { value: 'logs', title: 'Logs', icon: 'logs' },
                { value: 'metrics', title: 'Metrics', icon: 'chart-line' },
              ],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const IconOnly = meta.story({
  name: 'Icon-only trigger',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': 'grid' } },
          '@block/option': {
            single: {
              display: 'icon_only',
              placeholder: 'View',
              options: [
                { value: 'grid', title: 'Grid', icon: 'layout-grid' },
                { value: 'list', title: 'List', icon: 'list' },
                { value: 'chart', title: 'Chart', icon: 'chart-area' },
              ],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const IconOnlyFallback = meta.story({
  name: 'Icon-only trigger (fallback icon)',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': '' } },
          '@block/option': {
            single: {
              display: 'icon_only',
              placeholder: 'Break down by',
              options: [{ value: 'None' }, { value: 'By host' }, { value: 'By region' }],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const Multiple = meta.story({
  name: 'Multiple',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': { defaults: [] } } },
          '@block/option': {
            multiple: {
              options: [{ value: 'Red' }, { value: 'Green' }, { value: 'Blue' }],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const Placeholder = meta.story({
  name: 'Placeholder',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': '' } },
          '@block/option': {
            single: {
              placeholder: 'Choose a fruit…',
              options: [{ value: 'Apple' }, { value: 'Banana' }, { value: 'Cherry' }],
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      }}
    />
  ),
});

export const Empty = meta.story({
  name: 'Empty options',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { selected: { '@expr/state': '' } },
          '@block/option': {
            single: {
              placeholder: 'No items available',
              options: [],
              selected: { '@expr/context_state': 'selected' },
            },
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
        // Literal `selected` (not a writable `Subject`) → the combobox is read-only.
        '@block/option': {
          single: {
            options: [{ value: 'Alpha' }, { value: 'Beta' }, { value: 'Gamma' }],
            selected: 'Beta',
          },
        },
      }}
    />
  ),
});

// ────────────────────────────────────────────────────────────────────
// Component-level stories mount OptionComponent directly with the
// dropdown forced open so the async states (which the reducer surfaces
// transiently while options resolve) are visible as stable snapshots.
// ────────────────────────────────────────────────────────────────────

interface ControlledOptionProps {
  options?: ElementOptionItem[];
  loading?: boolean;
  error?: Error;
  placeholder?: string;
}

/**
 * Renders the element component with real controlled state, opened by default so
 * the async-state stories show the list immediately — but still interactive, so
 * Escape / click-outside close it and clicking the input reopens it.
 */
function ControlledOption({
  options = [],
  loading = false,
  error,
  placeholder,
}: ControlledOptionProps) {
  const [selected, setSelected] = useState<string | string[]>('');
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(true);

  return (
    <OptionComponent
      placeholder={placeholder}
      multiple={false}
      selected={selected}
      setSelected={setSelected}
      input={input}
      setInput={setInput}
      options={options}
      search="external"
      clearable={false}
      display="full"
      loading={loading}
      error={error}
      open={open}
      setOpen={setOpen}
    />
  );
}

export const Loading = meta.story({
  name: 'Loading (options resolving)',
  render: () => <ControlledOption loading placeholder="Loading options…" />,
});

export const ErrorState = meta.story({
  name: 'Error (failed to resolve options)',
  render: () => <ControlledOption error={new Error('Failed to load options')} />,
});

export const ErrorWithResults = meta.story({
  name: 'Error with stale results',
  render: () => (
    <ControlledOption
      options={[{ value: 'Alpha' }, { value: 'Beta' }]}
      error={new Error('Failed to refresh options')}
    />
  ),
});

export const ManyWithError = meta.story({
  name: 'Scrolling options + pinned error banner',
  render: () => (
    <ControlledOption
      options={Array.from({ length: 24 }, (_, i) => ({
        value: `Option ${(i + 1).toString()}`,
      }))}
      error={
        new Error(
          'Failed to refresh options — the upstream query timed out and the list may be stale',
        )
      }
    />
  ),
});
