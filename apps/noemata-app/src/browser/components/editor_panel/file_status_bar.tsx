import { Box, Button, HStack, Icon, Text } from '@chakra-ui/react';
import { LuChevronRight, LuLock } from 'react-icons/lu';
import { Tooltip } from '../../ui/tooltip.tsx';
import { edgeRule } from '../../ui/rule.ts';
import type { FileAccess, ReadOnlyAccess } from './file_access.ts';

export interface FileStatusBarProps {
  path: string;
  access: FileAccess;
  /** Whether the overlay file named by a managed file's access exists. */
  overlayExists: boolean;
  /** Shows the folder at `path` in the file browser. */
  onRevealFolder(path: string): void;
  onOpenFile(path: string): void;
}

/**
 * A bar under the editor with the active file's path, whose folders reveal
 * themselves in the file browser. A read-only file shows a lock whose tooltip
 * gives the reason, and a managed file with an existing overlay links to it.
 */
export function FileStatusBar({
  path,
  access,
  overlayExists,
  onRevealFolder,
  onOpenFile,
}: FileStatusBarProps) {
  const segments = path.split('/');
  const fileName = segments.at(-1) ?? path;
  const overlayPath = access.type === 'managed' && overlayExists ? access.overlayPath : null;
  return (
    <HStack
      height="7"
      flexShrink={0}
      gap="md"
      paddingX="md"
      bg="bg.subtle"
      {...edgeRule('top', 'border')}
    >
      <HStack as="nav" aria-label="File path" gap="2xs" minW={0} flexGrow={1} title={path}>
        {segments.slice(0, -1).map((segment, index) => (
          <HStack key={index} gap="2xs" minW={0} flexShrink={1}>
            <Box
              as="button"
              layerStyle="interactive"
              borderRadius="xs"
              paddingX="2xs"
              minW={0}
              onClick={() => onRevealFolder(segments.slice(0, index + 1).join('/'))}
            >
              <Text textStyle="caption" color="fg.muted" truncate>
                {segment}
              </Text>
            </Box>
            <Icon color="fg.subtle" boxSize="3" flexShrink={0}>
              <LuChevronRight />
            </Icon>
          </HStack>
        ))}
        <Text textStyle="caption" color="fg" truncate flexShrink={0} maxW="full">
          {fileName}
        </Text>
      </HStack>
      {access.type === 'writable' ? null : (
        <HStack gap="sm" flexShrink={0}>
          <Tooltip content={readOnlyReason(access)} openDelay={300}>
            <HStack gap="xs" color="fg.muted" tabIndex={0}>
              <Icon boxSize="3">
                <LuLock />
              </Icon>
              <Text textStyle="caption">Read-only</Text>
            </HStack>
          </Tooltip>
          {overlayPath === null ? null : (
            <Button size="xs" variant="link" onClick={() => onOpenFile(overlayPath)}>
              Edit overrides
            </Button>
          )}
        </HStack>
      )}
    </HStack>
  );
}

/** Why a read-only file cannot be saved, and where its changes go. */
function readOnlyReason(access: ReadOnlyAccess): string {
  switch (access.type) {
    case 'no_writable_layer':
      return 'This workspace does not accept changes to this file.';
    case 'pack_manifest':
      return 'The integration install writes this pack manifest.';
    case 'managed':
      return access.overlayPath === null
        ? `The ${access.integrationId} integration installed this file.`
        : `The ${access.integrationId} integration installed this file. Put changes in ${access.overlayPath.split('/').pop()}.`;
  }
}
