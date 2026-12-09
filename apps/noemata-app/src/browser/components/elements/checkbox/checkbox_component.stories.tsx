import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/checkbox',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { checked: { '@expr/state': false } },
          '@block/checkbox': {
            title: 'Accept terms and conditions',
            checked: { '@expr/context_state': 'checked' },
          },
        },
      }}
    />
  ),
});

export const Checked = meta.story({
  name: 'Checked',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { checked: { '@expr/state': true } },
          '@block/checkbox': {
            title: 'Notifications enabled',
            checked: { '@expr/context_state': 'checked' },
          },
        },
      }}
    />
  ),
});

export const NoTitle = meta.story({
  name: 'No title',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { checked: { '@expr/state': false } },
          '@block/checkbox': { title: '', checked: { '@expr/context_state': 'checked' } },
        },
      }}
    />
  ),
});

export const ReadOnly = meta.story({
  name: 'Read-only',
  render: () => (
    // A literal binding (not a writable `Subject`) → the control is disabled.
    <ElementStory block={{ '@block/checkbox': { title: 'Accepted (read-only)', checked: true } }} />
  ),
});

export const SwitchVariant = meta.story({
  name: 'Switch',
  render: () => (
    <ElementStory
      block={{
        '@block/context': {
          extend: { off: { '@expr/state': false }, on: { '@expr/state': true } },
          '@block/column': {
            gap: 'md',
            items: [
              {
                '@block/checkbox': {
                  title: 'Show resolved alerts',
                  display: 'switch',
                  checked: { '@expr/context_state': 'off' },
                },
              },
              {
                '@block/checkbox': {
                  title: 'Notifications enabled',
                  display: 'switch',
                  checked: { '@expr/context_state': 'on' },
                },
              },
              {
                '@block/checkbox': { title: 'Off (read-only)', display: 'switch', checked: false },
              },
              { '@block/checkbox': { title: 'On (read-only)', display: 'switch', checked: true } },
              {
                '@block/checkbox': {
                  title: 'Checkbox for comparison',
                  checked: { '@expr/context_state': 'on' },
                },
              },
            ],
          },
        },
      }}
    />
  ),
});

export const ChangeTrigger = meta.story({
  name: 'Change trigger',
  render: () => (
    // A read-only binding stays interactive with `change`: each toggle opens
    // the drawer with the toggled value in scope as `checked`.
    <ElementStory
      block={{
        '@block/checkbox': {
          title: 'Enabled',
          display: 'switch',
          checked: true,
          change: {
            '@block/drawer': {
              title: {
                '@expr/case': {
                  lookup: {
                    from: { '@expr/get': 'checked' },
                    cases: { true: 'Enable', false: 'Disable' },
                  },
                },
              },
              size: 'sm',
              '@block/text': {
                text: {
                  '@expr/case': {
                    lookup: {
                      from: { '@expr/get': 'checked' },
                      cases: {
                        true: 'The command that enables the entry would run here.',
                        false: 'The command that disables the entry would run here.',
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }}
    />
  ),
});

export const Variants = meta.story({
  name: 'Variants',
  render: () => (
    <ElementStory
      block={{
        '@block/column': {
          gap: 'md',
          items: (['checkbox', 'switch'] as const).flatMap((display) =>
            (['secondary', 'primary'] as const).map((variant) => ({
              '@block/row': {
                gap: 'lg',
                items: [false, true].map((checked) => ({
                  '@block/checkbox': {
                    title: `${display}, ${variant}, ${checked ? 'on' : 'off'}`,
                    display,
                    variant,
                    checked: { '@expr/state': checked },
                  },
                })),
              },
            })),
          ),
        },
      }}
    />
  ),
});
