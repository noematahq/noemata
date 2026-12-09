import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/switch',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { traces_mode: { '@expr/state': 'Recent' } },
          '@block/switch': {
            traces_mode: {
              Recent: 'Recent',
              Slowest: 'Slowest',
              Errors: 'Errors',
            },
          },
        },
      }}
    />
  ),
});

export const ExpressionLabels = meta.story({
  name: 'Expression labels',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { unit: { '@expr/state': 'bytes' } },
          '@block/switch': {
            unit: {
              bytes: { '@expr/literal': 'Bytes' },
              bits: { '@expr/literal': 'Bits' },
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
    // The slot resolves to a computed literal (not a writable `Subject`), so the
    // binding is read-only and the control disables.
    <ElementStory
      block={{
        '@block/context': {
          extend: { mode: { '@expr/literal': 'a' } },
          '@block/switch': { mode: { a: 'A', b: 'B' } },
        },
      }}
    />
  ),
});

export const DrivesACase = meta.story({
  name: 'Drives a @block/case',
  render: () => (
    // The switch writes `status`; the sibling `@block/case` reads the same slot
    // and swaps its badge as the selection changes.
    <ElementStory
      block={{
        '@block/context': {
          extend: { status: { '@expr/state': 'ok' } },
          '@block/stack': {
            direction: 'column',
            gap: 'md',
            items: [
              { '@block/switch': { status: { ok: 'OK', warn: 'Warn', error: 'Error' } } },
              {
                '@block/case': {
                  lookup: {
                    from: { '@expr/get': 'status' },
                    cases: {
                      ok: { '@block/badge': 'Healthy' },
                      warn: { '@block/badge': 'Degraded' },
                      error: { '@block/badge': 'Down' },
                    },
                  },
                },
              },
            ],
          },
        },
      }}
    />
  ),
});
