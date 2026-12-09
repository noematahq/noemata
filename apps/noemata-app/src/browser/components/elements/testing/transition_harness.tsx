import { useMemo, useState, useSyncExternalStore } from 'react';
import { Box, Button, HStack, Stack } from '@chakra-ui/react';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Table } from '@noemata/table/table.ts';
import { outlineRule } from '../../../ui/rule.ts';
import { createControllableQueryRuntime } from './controllable_query_runtime.ts';
import { ElementStory } from './element_story.tsx';

/**
 * Drives one query-backed block through its lifecycle via four controls:
 *
 * - **Resolve** — settle the in-flight query with data → resolved.
 * - **Empty** — settle it with a zero-row table → the block's empty state.
 * - **Reject** — fail the in-flight query → error (or, after a first resolve,
 *   a non-destructive error overlay over the stale render).
 * - **Refetch** — change the query (a new nonce) so it re-executes; the prior
 *   render is held while the new fetch is in flight (stale-while-revalidate).
 *
 * Resolve, Empty, and Reject stay disabled until the block's query is in flight.
 * Use `settleQuery` (`./settle_query.ts`) in a play function to wait for an
 * enabled settle button and click it.
 *
 * Pass *stable* `makeBlock` / `makeTable` (module-level) so a re-render doesn't
 * rebuild the block and spuriously refetch. A `frameId` is set so the
 * height-reservation path is exercised across the transitions.
 */
export function TransitionHarness({
  makeBlock,
  makeTable,
  frameId,
  height = '280px',
}: {
  makeBlock: (query: string) => Block;
  makeTable: (variant: 'data' | 'empty') => Table;
  frameId: string;
  height?: string;
}) {
  const [ctl] = useState(createControllableQueryRuntime);
  const pending = useSyncExternalStore(ctl.subscribe, ctl.isPending);
  const [nonce, setNonce] = useState(0);
  const block = useMemo(() => makeBlock(`SELECT * FROM spans -- ${nonce}`), [makeBlock, nonce]);

  return (
    <Stack gap="sm" align="stretch">
      <HStack gap="xs">
        <Button
          size="xs"
          variant="secondary"
          disabled={!pending}
          onClick={() => ctl.resolve(makeTable('data'))}
        >
          Resolve
        </Button>
        <Button
          size="xs"
          variant="secondary"
          disabled={!pending}
          onClick={() => ctl.resolve(makeTable('empty'))}
        >
          Empty
        </Button>
        <Button
          size="xs"
          variant="secondary"
          disabled={!pending}
          onClick={() => ctl.reject(new Error('Query failed: connection reset by peer'))}
        >
          Reject
        </Button>
        <Button size="xs" variant="secondary" onClick={() => setNonce((n) => n + 1)}>
          Refetch
        </Button>
      </HStack>
      <Box height={height} {...outlineRule('border')} borderRadius="md" overflow="hidden">
        <ElementStory block={block} frameRuntime={ctl.runtime} frameId={frameId} />
      </Box>
    </Stack>
  );
}
