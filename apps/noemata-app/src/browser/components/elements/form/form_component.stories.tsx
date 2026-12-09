import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Triggerable } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { FormConfigure } from '@noemata/frames-schema/forms/form_definition.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/form',
  component: ElementStory,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <Box width="640px">
        <Story />
      </Box>
    ),
  ],
});

/** Opens a drawer that shows the submitted values. */
const SUBMIT: Triggerable = {
  '@block/drawer': {
    title: 'Submitted values',
    size: 'sm',
    '@block/text': {
      text: {
        '@expr/handlebars':
          'service {{values.service}} · threshold {{values.threshold}} · every {{values.every}} · level {{values.level}} · notify {{values.notify}}',
      },
    },
  },
};

const FORM: FormConfigure = {
  form: {
    fields: [
      {
        key: 'service',
        title: 'Service',
        description: 'The service the detector watches.',
        required: true,
        text: { placeholder: 'checkout' },
      },
      { key: 'threshold', title: 'Threshold', number: { default: 0.05, minimum: 0, maximum: 1 } },
      { key: 'every', title: 'Run every', duration: { default: '5m' } },
      { key: 'since', title: 'Watch since', date: {} },
      {
        key: 'level',
        title: 'Severity',
        select: {
          options: [{ value: 'warning' }, { value: 'critical', title: 'Critical' }],
          default: 'warning',
        },
      },
      {
        key: 'channels',
        title: 'Channels',
        multiselect: { options: [{ value: 'slack' }, { value: 'pagerduty' }, { value: 'email' }] },
      },
      { key: 'notify', title: 'Notify on resolve', confirm: { default: true } },
    ],
  },
};

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{ '@block/form': { form: FORM, submit: SUBMIT, submit_title: 'Create' } }}
    />
  ),
});

export const Seeded = meta.story({
  name: 'Seeded values',
  render: () => (
    <ElementStory
      block={{
        '@block/form': {
          form: FORM,
          values: { service: 'payments', threshold: 0.2, channels: ['slack', 'email'] },
          submit: SUBMIT,
        },
      }}
    />
  ),
});

export const Wizard = meta.story({
  name: 'Wizard with previews',
  render: () => (
    <ElementStory
      block={{
        '@block/form': {
          form: {
            wizard: {
              steps: [
                {
                  title: 'Target',
                  description: 'Choose what the detector watches.',
                  fields: [FORM.form.fields[0]!, FORM.form.fields[3]!],
                },
                {
                  title: 'Detection',
                  description: 'Set the threshold and the cadence.',
                  fields: [FORM.form.fields[1]!, FORM.form.fields[2]!],
                  preview: {
                    '@block/text': {
                      text: {
                        '@expr/handlebars':
                          'Alerts when the error rate of {{service}} exceeds {{threshold}}, checked every {{every}}.',
                      },
                      color: 'muted',
                      size: 'sm',
                    },
                  },
                },
                {
                  title: 'Notification',
                  description: 'Choose who hears about it.',
                  fields: [FORM.form.fields[4]!, FORM.form.fields[5]!, FORM.form.fields[6]!],
                },
              ],
              preview: {
                '@block/panel': {
                  title: 'Summary',
                  '@block/code': {
                    language: 'json',
                    code: {
                      '@expr/handlebars':
                        '{\n  "service": "{{service}}",\n  "threshold": {{threshold}},\n  "every": "{{every}}",\n  "level": "{{level}}"\n}',
                    },
                  },
                },
              },
            },
          },
          submit: SUBMIT,
          submit_title: 'Create workflow',
        },
      }}
    />
  ),
});

export const CompletedSteps = meta.story({
  name: 'Wizard with completed and review steps',
  render: () => (
    <ElementStory
      block={{
        '@block/form': {
          completed_steps: [
            {
              title: 'Template',
              edit: { frame_id: '+/manage/workflows/new' },
              '@block/text': { text: 'Error-rate alert', size: 'sm' },
            },
          ],
          form: {
            wizard: {
              steps: [
                {
                  title: 'Entry',
                  description: 'Choose the file and name for the new workflow.',
                  fields: [{ key: 'name', title: 'Name', required: true, text: {} }],
                },
                {
                  title: 'Configure',
                  fields: [FORM.form.fields[0]!, FORM.form.fields[1]!],
                },
              ],
            },
          },
          submit: {
            step: {
              title: 'Review',
              description: 'Preview the entry before it is written.',
              submit_title: 'Create',
              submit: SUBMIT,
              '@block/text': {
                text: { '@expr/handlebars': 'Creates {{values.name}} for {{values.service}}.' },
                size: 'sm',
              },
            },
          },
        },
      }}
    />
  ),
});

export const PreviewControl = meta.story({
  name: 'Field preview writes the value',
  render: () => (
    // Both controls bind the same field slot, so changing either control updates the other.
    <ElementStory
      block={{
        '@block/form': {
          form: {
            form: {
              fields: [
                {
                  key: 'level',
                  title: 'Severity',
                  select: {
                    options: [{ value: 'warning' }, { value: 'critical' }],
                    default: 'warning',
                  },
                  preview: {
                    '@block/switch': { level: { warning: 'Warning', critical: 'Critical' } },
                  },
                },
              ],
            },
          },
          submit: SUBMIT,
          '@block/text': {
            text: 'The control below the field writes the same value.',
            size: 'sm',
            color: 'muted',
          },
        },
      }}
    />
  ),
});

export const Secret = meta.story({
  name: 'Secret field without a workspace',
  render: () => (
    // Stories have no workspace or command runner, so secret listing and creation report errors.
    <ElementStory
      block={{
        '@block/form': {
          form: {
            form: {
              fields: [{ key: 'token', title: 'Bot token', required: true, secret: {} }],
            },
          },
          submit: SUBMIT,
        },
      }}
    />
  ),
});

export const Required = meta.story({
  name: 'Required fields',
  render: () => (
    // Submit with the fields empty to see the messages.
    <ElementStory
      block={{
        '@block/form': {
          form: {
            form: {
              fields: [
                { key: 'name', title: 'Name', required: true, text: {} },
                {
                  key: 'count',
                  title: 'Count',
                  required: true,
                  number: { integer: true, minimum: 1 },
                },
                { key: 'when', title: 'When', required: true, date: {} },
                {
                  key: 'kind',
                  title: 'Kind',
                  required: true,
                  select: { options: [{ value: 'a' }, { value: 'b' }] },
                },
              ],
            },
          },
          submit: SUBMIT,
        },
      }}
    />
  ),
});
