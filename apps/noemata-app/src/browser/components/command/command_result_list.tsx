import { Fragment } from 'react';
import { Kbd, Separator } from '@chakra-ui/react';
import { TypeaheadRow } from '../typeahead/typeahead_row.tsx';
import { TypeaheadList } from '../typeahead/typeahead_list.tsx';
import { TypeaheadEmptyState } from '../typeahead/typeahead_status.tsx';
import { resultRowKey, type ResultBlock } from './command_result_blocks.ts';
import { CommandMoreRow } from './command_more_row.tsx';
import type { Command } from './command_types.ts';
import { formatShortcut } from './shortcut_utils.ts';

interface CommandResultListProps {
  blocks: ResultBlock[];
  highlightedIndex: number;
  /**
   * Returns a link command's destination, or `undefined` for an action.
   */
  commandHref: (command: Command) => string | undefined;
  onSelect: (command: Command) => void;
  /** Expand a collapsed group in place (its "N more…" row was selected). */
  onExpandGroup: (group: string) => void;
  listboxId: string;
  /** Async providers are in flight — show "Loading…" instead of "No results". */
  isLoading: boolean;
}

/**
 * Listbox of command results in {@link ResultBlock} structure: hairline
 * separators between blocks, none within — so the expanded instances of one
 * frame read as a single unit. Every row is the shared {@link TypeaheadRow}
 * in comfortable (two-line) density; a collapsed group closes with a
 * {@link CommandMoreRow}. Keyboard navigation is handled by the parent
 * (`CommandPalette`), which maintains the `highlightedIndex` over the
 * flattened row order; rows scroll into view as the highlight moves. With no
 * results, shows the shared {@link TypeaheadEmptyState} row — "Loading…"
 * while fetching, otherwise "No results".
 */
export function CommandResultList({
  blocks,
  highlightedIndex,
  commandHref,
  onSelect,
  onExpandGroup,
  listboxId,
  isLoading,
}: CommandResultListProps) {
  if (blocks.length === 0) {
    // Command rows are the comfortable (two-line) density — match it so the
    // placeholder is the same height as a result row.
    return (
      <TypeaheadEmptyState isLoading={isLoading} emptyLabel="No results" density="comfortable" />
    );
  }

  let rowIndex = 0;
  return (
    <TypeaheadList id={listboxId}>
      {blocks.map((block, blockIndex) => (
        <Fragment key={resultRowKey(block.rows[0]!)}>
          {blockIndex > 0 && <Separator />}
          {block.rows.map((row) => {
            const index = rowIndex++;
            const id = `command-option-${index}`;
            return row.kind === 'command' ? (
              <TypeaheadRow
                key={resultRowKey(row)}
                id={id}
                highlighted={index === highlightedIndex}
                scrollIntoViewOnHighlight
                onSelect={() => onSelect(row.command)}
                href={commandHref(row.command)}
                icon={row.command.icon}
                label={row.command.label}
                description={row.command.description}
                endContent={
                  row.command.shortcut && (
                    <Kbd size="sm">{formatShortcut(row.command.shortcut)}</Kbd>
                  )
                }
              />
            ) : (
              <CommandMoreRow
                key={resultRowKey(row)}
                id={id}
                hiddenCount={row.hiddenCount}
                highlighted={index === highlightedIndex}
                onSelect={() => onExpandGroup(row.group)}
              />
            );
          })}
        </Fragment>
      ))}
    </TypeaheadList>
  );
}
