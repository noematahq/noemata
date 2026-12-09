import { HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { LuCircleX, LuMessageSquarePlus, LuTriangleAlert } from 'react-icons/lu';
import { BANNER_SURFACE_STYLES } from '../../components/banner/banner_surface.ts';
import { FilePath } from '../../components/file_change_list/file_path.tsx';
import { IconButton } from '../../ui/icon_button.tsx';
import { edgeRule } from '../../ui/rule.ts';
import { TINT } from '../../ui/tint.ts';
import { Tooltip } from '../../ui/tooltip.tsx';
import { openableRowProps } from './openable_row.ts';
import type { PublishIssue } from './publish_types.ts';

/**
 * Lists findings of one severity on the error or warning banner surface.
 * Selecting a finding opens its file in the editor at the finding, and each
 * finding's button adds it to the agent prompt.
 */
export function ValidationFindings({
  tone,
  issues,
  onReveal,
  onAttach,
}: {
  tone: 'error' | 'warning';
  issues: readonly PublishIssue[];
  /** Opens a finding's file in the editor at the finding. */
  onReveal: (issue: PublishIssue) => void;
  /** Adds findings to the agent prompt. */
  onAttach: (issues: readonly PublishIssue[]) => void;
}) {
  return (
    <Stack
      gap="none"
      css={BANNER_SURFACE_STYLES[tone]}
      // The findings keep the default text color; their icons carry the severity.
      color="fg"
    >
      {issues.map((issue) => (
        <HStack
          key={`${issue.path}:${issue.pointer ?? ''}:${issue.state ?? ''}:${issue.message}`}
          {...openableRowProps(() => onReveal(issue), false)}
          layerStyle="interactive"
          gap="sm"
          alignItems="start"
          paddingX="md"
          paddingY="sm"
          _hover={{ bg: TINT.faint }}
          _active={{ bg: TINT.soft }}
          {...edgeRule('bottom', 'colorPalette.muted')}
        >
          <Icon boxSize="4" color={tone === 'error' ? 'fg.error' : 'fg.warning'}>
            {tone === 'error' ? <LuCircleX /> : <LuTriangleAlert />}
          </Icon>
          <Stack gap="none" flex="1" minW="0">
            <FilePath path={issue.path} />
            <Text textStyle="caption">
              {issue.message}
              {issue.pointer === null ? null : ` · ${issue.pointer}`}
              {issue.state === null ? null : ` · ${issue.state}`}
            </Text>
          </Stack>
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
