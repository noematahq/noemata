import type { ReactNode } from 'react';
import { Stack, type StackProps } from '@chakra-ui/react';

export interface TypeaheadListProps extends StackProps {
  /** The rows — typically `TypeaheadRow`s. */
  children: ReactNode;
}

/**
 * A listbox of typeahead rows. Square by construction (no radius); the bordered
 * container that frames it — and makes it read as a continuation of the input —
 * is the caller's (the command palette's scroll box, the search dropdown's
 * `TypeaheadSurface`).
 *
 * Rows render edge-to-edge (no inner padding) so any separators and the row
 * highlight meet the container's side borders. Separators are the caller's
 * concern — the command result list draws its own between result blocks.
 */
export function TypeaheadList({ children, ...rest }: TypeaheadListProps) {
  return (
    <Stack role="listbox" gap="none" {...rest}>
      {children}
    </Stack>
  );
}
