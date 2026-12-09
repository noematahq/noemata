import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/field_filter',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/field_filter': {
          field: 'StatusCode',
          placeholder: 'Filter by status…',
        },
      }}
    />
  ),
});

export const WithExpressionPlaceholder = meta.story({
  name: 'Expression placeholder',
  render: () => (
    <ElementStory
      block={{
        '@block/field_filter': {
          field: 'HttpMethod',
          placeholder: { '@expr/literal': 'Filter by method…' },
        },
      }}
    />
  ),
});

export const WithMockAutocomplete = meta.story({
  name: 'With mock autocomplete',
  render: () => (
    <ElementStory
      frameRuntime={createMockFrameRuntime({
        metadata: {
          values: async () => [
            { value: 'GET' },
            { value: 'POST' },
            { value: 'PUT' },
            { value: 'DELETE' },
          ],
        },
      })}
      block={{
        '@block/field_filter': {
          field: 'HttpMethod',
          placeholder: 'Filter by HTTP method…',
        },
      }}
    />
  ),
});

export const MultipleFilters = meta.story({
  name: 'Multiple filters',
  render: () => (
    <ElementStory
      frameRuntime={createMockFrameRuntime({
        metadata: {
          values: (async (opts: { field?: string }) => {
            if (opts.field === 'StatusCode') {
              return [{ value: '200' }, { value: '404' }, { value: '500' }];
            }
            if (opts.field === 'HttpMethod') {
              return [{ value: 'GET' }, { value: 'POST' }];
            }
            return [];
          }) as DBViewMetadata['values'],
        },
      })}
      block={{
        '@block/stack': {
          direction: 'column',
          gap: 'md',
          items: [
            {
              '@block/field_filter': {
                field: 'StatusCode',
                placeholder: 'Filter by status code…',
              },
            },
            {
              '@block/field_filter': {
                field: 'HttpMethod',
                placeholder: 'Filter by HTTP method…',
              },
            },
          ],
        },
      }}
    />
  ),
});
