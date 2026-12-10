import { useState, useCallback, useId, useMemo } from 'react';
import { Box } from '@chakra-ui/react';
import { typeaheadListSnapHeight } from '../typeahead/typeahead_row_metrics.ts';
import { TypeaheadErrorBanner } from '../typeahead/typeahead_status.tsx';
import { edgeRule } from '../../ui/rule.ts';
import type { CommandStore } from './command_store.ts';
import type { Command } from './command_types.ts';
import { useCommandSearch, type UseCommandSearchOptions } from './use_command_search.ts';
import { CommandSearchInput } from './command_search_input.tsx';
import { CommandResultList } from './command_result_list.tsx';
import { buildResultBlocks, flattenBlocks } from './command_result_blocks.ts';
import { navigateViaAnchor } from './navigate_via_anchor.ts';

/** Hard cap on rendered (collapsed) rows so a large catalog can't flood the listbox. */
const MAX_RESULTS = 20;

export interface CommandPaletteProps {
  store: CommandStore;
  /**
   * Returns a link command's destination, or `undefined` for an action.
   */
  commandHref: (command: Command) => string | undefined;
  initialQuery?: string;
  searchOptions?: UseCommandSearchOptions;
  /** Overrides the search input placeholder. */
  placeholder?: string;
  /**
   * Maximum number of visible result rows before the list scrolls. Defaults to
   * the comfortable-density snap (5 rows).
   */
  visibleItems?: number;
  /** Called when a command is selected (Enter or click). */
  onExecute?: (command: Command, query: string) => void;
  /** Called when Escape is pressed. */
  onClose?: () => void;
}

/**
 * Standalone command palette: search input + grouped result list.
 *
 * Used inside `CommandModal` (wrapped in a Dialog) and can also be rendered
 * directly in stories or embedded UIs without a modal overlay.
 */
export function CommandPalette({
  store,
  commandHref,
  initialQuery = '',
  searchOptions,
  placeholder,
  visibleItems,
  onExecute,
  onClose,
}: CommandPaletteProps) {
  const [query, setQuery] = useState(initialQuery);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  // Groups the user expanded in place, reset when the query changes (the
  // result set they apply to is gone).
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const listboxId = useId();

  const {
    commands: allCommands,
    isSearching,
    error,
  } = useCommandSearch(query, store, searchOptions);
  const blocks = useMemo(
    () => buildResultBlocks(allCommands, expandedGroups, MAX_RESULTS),
    [allCommands, expandedGroups],
  );
  const rows = useMemo(() => flattenBlocks(blocks), [blocks]);
  const totalCount = rows.length;

  // Clamp the stored highlight at render so a shrinking result set (async
  // results resolving to fewer items than are listed, without the query — and
  // thus `handleQueryChange`'s reset — changing) can't point past the end.
  const activeIndex = totalCount === 0 ? 0 : Math.min(highlightedIndex, totalCount - 1);

  const handleSelect = useCallback(
    (command: Command) => {
      onExecute?.(command, query);
    },
    [onExecute, query],
  );

  const handleExpandGroup = useCallback((group: string) => {
    setExpandedGroups((previous) => new Set(previous).add(group));
  }, []);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      switch (event.key) {
        case 'ArrowDown': {
          event.preventDefault();
          setHighlightedIndex((prev) =>
            totalCount > 0 ? (Math.min(prev, totalCount - 1) + 1) % totalCount : 0,
          );
          break;
        }
        case 'ArrowUp': {
          event.preventDefault();
          setHighlightedIndex((prev) =>
            totalCount > 0 ? (Math.min(prev, totalCount - 1) - 1 + totalCount) % totalCount : 0,
          );
          break;
        }
        case 'Enter': {
          event.preventDefault();
          const row = rows[activeIndex];
          if (row === undefined) {
            break;
          }
          if (row.kind === 'more') {
            // Expand in place: the revealed rows take this row's position, so
            // the highlight lands on the first newly shown instance.
            handleExpandGroup(row.group);
            break;
          }
          const command = row.command;
          const href = commandHref(command);
          if (href) {
            // Route through the link interceptor (TanStack Router) via the
            // shared helper, then close — mirrors a mouse click on the result,
            // without depending on the rendered anchor's DOM structure.
            navigateViaAnchor(href);
            onClose?.();
          } else {
            handleSelect(command);
          }
          break;
        }
        case 'Escape': {
          event.preventDefault();
          onClose?.();
          break;
        }
      }
    },
    [totalCount, rows, activeIndex, commandHref, handleSelect, handleExpandGroup, onClose],
  );

  const handleQueryChange = useCallback((value: string) => {
    setQuery(value);
    setHighlightedIndex(0);
    setExpandedGroups(new Set());
  }, []);

  const activeDescendantId = totalCount > 0 ? `command-option-${activeIndex}` : undefined;

  return (
    <Box background="bg.panel" boxShadow="lg" width="full">
      <CommandSearchInput
        value={query}
        onChange={handleQueryChange}
        onKeyDown={handleKeyDown}
        listboxId={listboxId}
        activeDescendantId={activeDescendantId}
        placeholder={placeholder}
        isSearching={isSearching}
      />
      {/* Bordered frame around the list + error banner so a banner closes the
          box at the bottom (the scroll list itself carries no border). */}
      <Box {...edgeRule(['start', 'end', 'bottom'], 'border')}>
        <Box
          overflowY="auto"
          scrollSnapType="y mandatory"
          css={{
            // A fixed height of exactly N comfortable rows, so the modal is always
            // the same size and centres consistently regardless of result count.
            // `content-box` keeps the snap height measuring the rows only, so the
            // last row never clips against the frame border.
            boxSizing: 'content-box',
            height: typeaheadListSnapHeight('comfortable', visibleItems),
          }}
        >
          <CommandResultList
            commandHref={commandHref}
            blocks={blocks}
            highlightedIndex={activeIndex}
            onSelect={handleSelect}
            onExpandGroup={handleExpandGroup}
            listboxId={listboxId}
            isLoading={isSearching}
          />
        </Box>
        {error && <TypeaheadErrorBanner error={error} />}
      </Box>
    </Box>
  );
}
