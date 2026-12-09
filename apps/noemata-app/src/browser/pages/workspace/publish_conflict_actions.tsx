import { Button, HStack } from '@chakra-ui/react';
import type { ConflictSide } from './publish_types.ts';
import { TINTED_BUTTON } from './tinted_button.ts';

/**
 * Renders actions to keep the draft version or replace it with the published
 * version of a conflicted file. While a resolution runs, its button shows a
 * spinner and the button for the other side is disabled.
 */
export function PublishConflictActions({
  path,
  onResolve,
  disabled,
  resolving,
}: {
  path: string;
  onResolve: (path: string, side: ConflictSide) => void;
  disabled: boolean;
  /** The side being written while a resolution of the path runs, or `null` when none runs. */
  resolving: ConflictSide | null;
}) {
  return (
    <HStack gap="sm" flexShrink={0}>
      <Button
        size="xs"
        variant="plain"
        {...TINTED_BUTTON}
        disabled={disabled || resolving === 'theirs'}
        loading={resolving === 'ours'}
        loadingText="Keeping…"
        onClick={() => onResolve(path, 'ours')}
      >
        Keep mine
      </Button>
      <Button
        size="xs"
        variant="plain"
        {...TINTED_BUTTON}
        disabled={disabled || resolving === 'ours'}
        loading={resolving === 'theirs'}
        loadingText="Taking…"
        onClick={() => onResolve(path, 'theirs')}
      >
        Take theirs
      </Button>
    </HStack>
  );
}
