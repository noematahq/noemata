import { Button, HStack, Icon, Text } from '@chakra-ui/react';
import { LuTriangleAlert } from 'react-icons/lu';
import { edgeRule } from '../../ui/rule.ts';
import type { FileConflict } from './editor_store.ts';

export interface ConflictBannerProps {
  conflict: FileConflict;
  /** Adopt the disk version (close the tab when the file was deleted). */
  onAcceptRemote(): void;
  /** Force-overwrite disk with the local buffer (recreating a deleted file). */
  onKeepLocal(): void;
}

/**
 * Per-tab banner shown when the active file conflicts with disk: the file
 * changed (or was deleted) underneath unsaved edits. Offers the two
 * resolutions the {@link FileConflict} model supports.
 */
export function ConflictBanner({ conflict, onAcceptRemote, onKeepLocal }: ConflictBannerProps) {
  const deleted = conflict.type === 'deleted';
  return (
    <HStack
      colorPalette="orange"
      bg="colorPalette.subtle"
      paddingX="md"
      paddingY="xs"
      gap="sm"
      {...edgeRule('bottom', 'border')}
      flexShrink={0}
    >
      <Icon color="fg.warning" boxSize="4">
        <LuTriangleAlert />
      </Icon>
      <Text textStyle="caption" flex="1">
        {deleted ? 'This file was deleted on disk.' : 'This file changed on disk.'}
      </Text>
      <Button size="xs" variant="outline" onClick={onAcceptRemote}>
        {deleted ? 'Discard & close' : 'Accept theirs'}
      </Button>
      <Button size="xs" variant="outline" onClick={onKeepLocal}>
        Keep mine
      </Button>
    </HStack>
  );
}
