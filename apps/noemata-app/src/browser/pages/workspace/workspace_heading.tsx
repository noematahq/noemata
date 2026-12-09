import { Heading, Stack, Text } from '@chakra-ui/react';

/** The number of changes and conflicts in the draft. */
export interface DraftCounts {
  changes: number;
  conflicts: number;
}

/**
 * The title of the Publish page above a summary of the draft.
 * `counts` is `null` while the draft status is being read.
 */
export function WorkspaceHeading({ title, counts }: { title: string; counts: DraftCounts | null }) {
  return (
    <Stack gap="xs" paddingTop="lg">
      <Heading size="lg">{title}</Heading>
      <Text color="fg.muted">{counts === null ? 'Reading your draft…' : summaryOf(counts)}</Text>
    </Stack>
  );
}

function summaryOf({ changes, conflicts }: DraftCounts): string {
  if (changes + conflicts === 0) {
    return 'Your draft matches what is published.';
  }
  const parts = [
    `${changes} ${changes === 1 ? 'change' : 'changes'}`,
    conflicts > 0 ? `${conflicts} ${conflicts === 1 ? 'conflict' : 'conflicts'}` : null,
  ].filter((part) => part !== null);
  return `${parts.join(' · ')} in your draft. Publishing makes them visible to everyone.`;
}
