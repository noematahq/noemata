import { Box, Collapsible, Spinner, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { DisclosureTrigger } from '../../components/debug_panel/disclosure.tsx';
import { outlineRule } from '../../ui/rule.ts';

/**
 * One section of the publish page under a title that collapses it. `count`
 * is the number of items, or `null` while it is unknown. A `notice` shows
 * under the title while the section is open, and in a smaller form beside the
 * title while it is closed. When `busy` names work in progress, a labelled
 * spinner appears beside the title.
 */
export function PublishSection({
  title,
  count,
  open,
  onOpenChange,
  notice,
  busy = null,
  children,
}: {
  title: string;
  count: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notice?: { open: ReactNode; closed: ReactNode };
  /** The work in progress, such as "Checking definitions", or `null` when none runs. */
  busy?: string | null;
  children: ReactNode;
}) {
  return (
    <Collapsible.Root open={open} onOpenChange={(details) => onOpenChange(details.open)}>
      <DisclosureTrigger open={open}>
        <Text textStyle="captionUppercase">{headingOf(title, count)}</Text>
        {busy === null ? null : (
          <Spinner size="xs" color="fg.subtle" aria-label={busy} title={busy} />
        )}
        {notice === undefined || open ? null : notice.closed}
      </DisclosureTrigger>
      {notice === undefined || !open ? null : <Box paddingTop="sm">{notice.open}</Box>}
      <Collapsible.Content>
        {/* Bottom padding separates open sections from the next section. */}
        <Stack gap="sm" paddingTop="sm" paddingBottom="lg">
          {children}
        </Stack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

function headingOf(title: string, count: number | null): string {
  return count === null ? title : `${title} (${count})`;
}

/** The framed line a section shows in place of its items. */
export function PublishSectionNote({ children }: { children: ReactNode }) {
  return (
    <Text color="fg.muted/80" paddingX="md" paddingY="sm" bg="bg.subtle" {...outlineRule('border')}>
      {children}
    </Text>
  );
}
