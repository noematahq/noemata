import { Button, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { LuCircleX, LuMessageSquarePlus, LuTriangleAlert } from 'react-icons/lu';
import { openableRowProps } from '../../pages/workspace/openable_row.ts';
import type { PublishIssue } from '../../pages/workspace/publish_types.ts';
import { IconButton } from '../../ui/icon_button.tsx';
import { edgeRule } from '../../ui/rule.ts';
import { TINT } from '../../ui/tint.ts';
import { Tooltip } from '../../ui/tooltip.tsx';

/**
 * The validation findings for the file open in the editor, between the tab
 * strip and the editor. Selecting a finding scrolls the editor to it. Each
 * finding, or all of them, can be added to the agent prompt.
 */
export function FileFindings({
  findings,
  onReveal,
  onAttach,
}: {
  findings: readonly PublishIssue[];
  onReveal(issue: PublishIssue): void;
  onAttach(issues: readonly PublishIssue[]): void;
}) {
  const errors = findings.filter((issue) => issue.severity === 'error').length;
  const ordered = [...findings].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1,
  );
  return (
    <Stack
      colorPalette={errors > 0 ? 'red' : 'orange'}
      gap="none"
      bg="colorPalette.subtle"
      flexShrink={0}
      maxH="40%"
      overflowY="auto"
      animationStyle="reveal"
      {...edgeRule('bottom', 'colorPalette.muted')}
    >
      <HStack gap="sm" paddingX="md" paddingY="xs" {...edgeRule('bottom', 'colorPalette.muted')}>
        <Text textStyle="label" fontWeight="medium" flex="1" minW="0">
          {summaryOf(errors, findings.length - errors)}
        </Text>
        <Button
          size="xs"
          variant="plain"
          bg={TINT.soft}
          color="fg"
          _hover={{ bg: TINT.medium }}
          _active={{ bg: TINT.strong }}
          flexShrink={0}
          onClick={() => onAttach(ordered)}
        >
          <LuMessageSquarePlus />
          Add all to chat
        </Button>
      </HStack>
      {ordered.map((issue) => (
        <HStack
          key={`${issue.pointer ?? ''}:${issue.state ?? ''}:${issue.message}`}
          {...openableRowProps(() => onReveal(issue), false)}
          layerStyle="interactive"
          gap="sm"
          alignItems="start"
          paddingX="md"
          paddingY="xs"
          _hover={{ bg: TINT.faint }}
          _active={{ bg: TINT.soft }}
          {...edgeRule('bottom', 'colorPalette.muted')}
        >
          <Icon boxSize="3.5" color={issue.severity === 'error' ? 'fg.error' : 'fg.warning'}>
            {issue.severity === 'error' ? <LuCircleX /> : <LuTriangleAlert />}
          </Icon>
          <Text textStyle="caption" flex="1" minW="0">
            {issue.message}
            {issue.pointer === null ? null : ` · ${issue.pointer}`}
            {issue.state === null ? null : ` · ${issue.state}`}
          </Text>
          <Tooltip content="Add to chat" openDelay={300}>
            <IconButton
              aria-label={`Add finding to chat: ${issue.message}`}
              size="xs"
              variant="ghost"
              colorPalette="gray"
              color="fg.muted"
              layerStyle="barButton"
              flexShrink={0}
              onClick={(event) => {
                event.stopPropagation();
                onAttach([issue]);
              }}
            >
              <LuMessageSquarePlus />
            </IconButton>
          </Tooltip>
        </HStack>
      ))}
    </Stack>
  );
}

function summaryOf(errors: number, warnings: number): string {
  return [
    errors > 0 ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : null,
    warnings > 0 ? `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : null,
  ]
    .filter((part) => part !== null)
    .join(' and ');
}
