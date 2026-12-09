import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box, Stack } from '@chakra-ui/react';
import { fn } from 'storybook/test';
import { outlineRule } from '../../ui/rule.ts';
import { STORY_ERRORS, STORY_WARNINGS } from './publish_story_data.ts';
import type { PublishValidation } from './publish_types.ts';
import { ValidationStatus } from './validation_status.tsx';

const meta = preview.meta({
  title: 'Pages/Workspace/ValidationStatus',
  component: ValidationStatus,
  decorators: [
    (Story) => (
      <Box maxW="3xl" padding="xl">
        <Story />
      </Box>
    ),
  ],
});

function Validations({
  schema,
  online,
  disabledReason = null,
}: {
  schema: PublishValidation;
  online: PublishValidation;
  disabledReason?: string | null;
}) {
  return (
    <Stack gap="sm">
      <Box {...outlineRule('border')}>
        <ValidationStatus
          title="Schema validation"
          validation={schema}
          onCheck={fn()}
          onCancel={'checking' in schema ? fn() : null}
          disabledReason={disabledReason}
          onReveal={fn()}
          onAttach={fn()}
        />
      </Box>
      <Box {...outlineRule('border')}>
        <ValidationStatus
          title="Online validation"
          validation={online}
          onCheck={fn()}
          onCancel={'checking' in online ? fn() : null}
          disabledReason={disabledReason}
          onReveal={fn()}
          onAttach={fn()}
        />
      </Box>
    </Stack>
  );
}

export const NotValidated = meta.story({
  name: 'Not validated yet',
  render: () => <Validations schema={{ idle: {} }} online={{ idle: {} }} />,
});

export const NothingToValidate = meta.story({
  name: 'Nothing to validate',
  render: () => (
    <Validations
      schema={{ idle: {} }}
      online={{ idle: {} }}
      disabledReason="Your draft matches what is published, so there is nothing to validate"
    />
  ),
});

export const Checking = meta.story({
  name: 'Schema validation running',
  render: () => <Validations schema={{ checking: { progress: null } }} online={{ idle: {} }} />,
});

export const OnlineChecking = meta.story({
  name: 'Online validation running',
  render: () => (
    <Validations
      schema={{ checked: { issues: [] } }}
      online={{
        checking: {
          progress: {
            target: '@opentelemetry/services/{ServiceName}/operations',
            state: 'default',
            index: 12,
            total: 87,
            failed: 1,
          },
        },
      }}
    />
  ),
});

export const Warnings = meta.story({
  name: 'Warnings (publish allowed)',
  render: () => (
    <Validations schema={{ checked: { issues: STORY_WARNINGS } }} online={{ idle: {} }} />
  ),
});

export const Errors = meta.story({
  name: 'Schema and online errors (publish blocked)',
  render: () => (
    <Validations
      schema={{ checked: { issues: STORY_ERRORS.filter((issue) => issue.state === null) } }}
      online={{ checked: { issues: STORY_ERRORS.filter((issue) => issue.state !== null) } }}
    />
  ),
});

export const ManyErrors = meta.story({
  name: 'More findings than the preview lists',
  render: () => (
    <Validations
      schema={{
        checked: {
          issues: Array.from({ length: 12 }, (_, index) => ({
            ...STORY_ERRORS[0]!,
            message: `Unknown template "tabs/overvew${index + 1}"`,
          })),
        },
      }}
      online={{ idle: {} }}
    />
  ),
});

export const ValidationFailed = meta.story({
  name: 'Schema validation could not run',
  render: () => (
    <Validations
      schema={{ failed: { message: 'The server is unavailable.' } }}
      online={{ idle: {} }}
    />
  ),
});
