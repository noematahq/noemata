import { Box, Stack } from '@chakra-ui/react';
import { outlineRule } from '../../ui/rule.ts';
import { useAttachIssues } from './use_attach_issues.ts';
import { useRevealIssue } from './use_reveal_issue.ts';
import { useWorkspaceDraft } from './use_workspace_draft.ts';
import { ValidationStatus } from './validation_status.tsx';

const NOTHING_TO_VALIDATE = 'Your draft matches what is published, so there is nothing to validate';

/**
 * Shows schema and online validation results for the draft, each in its own
 * frame. Selecting a finding opens its file in the editor at that location.
 * Run is disabled when the draft has no changes or conflicts.
 */
export function WorkspaceValidations() {
  const draft = useWorkspaceDraft();
  const reveal = useRevealIssue();
  const attach = useAttachIssues();
  const { status } = draft;
  const pending = status === null ? 0 : status.changes.length + status.conflicts.length;
  const disabledReason = status === null || pending > 0 ? null : NOTHING_TO_VALIDATE;
  return (
    <Stack gap="sm">
      <Box {...outlineRule('border')}>
        <ValidationStatus
          title="Schema validation"
          validation={draft.schema}
          onCheck={draft.checkSchema}
          onCancel={draft.cancelSchema}
          disabledReason={disabledReason}
          onReveal={reveal}
          onAttach={attach}
        />
      </Box>
      <Box {...outlineRule('border')}>
        <ValidationStatus
          title="Online validation"
          validation={draft.online}
          onCheck={draft.checkOnline}
          onCancel={draft.cancelOnline}
          disabledReason={disabledReason}
          onReveal={reveal}
          onAttach={attach}
        />
      </Box>
    </Stack>
  );
}
