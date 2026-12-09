import { Box, Stack } from '@chakra-ui/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LuPlus, LuX } from 'react-icons/lu';
import { CONTROL_HEIGHT } from '@noemata/ui';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import {
  filterFromSQL,
  filterSQL,
  type Filter,
  type FilterEntry,
} from '@noemata/frames/shared/blocks/runtime/filter_context.ts';
import type { ElementFilterBar } from '@noemata/frames/shared/blocks/nodes/blocks/filter_bar/filter_bar_element.ts';
import { AttachedButton, AttachedIconButton } from '../../../ui/attached_controls.tsx';
import { Tooltip } from '../../../ui/tooltip.tsx';
import { SearchInput } from '../search/search_input.tsx';
import { FilterPill } from './filter_pill.tsx';

/**
 * A filter's render identity: the authored expression plus label.
 * Deliberately excludes `disabled`, so toggling a pill updates its node
 * in place (and its opacity fade plays) instead of remounting it.
 */
function filterIdentity(filter: Filter): string {
  return `${filter.label ?? ''} ${filterSQL(filter) || JSON.stringify(filter.expression)}`;
}

/**
 * The input overlay's target: append a new predicate, or edit an existing
 * entry in place. Editing captures the {@link FilterEntry} at open — its
 * handle names the row through any concurrent reorder, and its filter is the
 * merge base — rather than a positional index that a sibling could invalidate
 * while the input is open.
 */
type EditorTarget = { mode: 'add' } | { mode: 'edit'; entry: FilterEntry };

/**
 * `@element/filter_bar` — the frame's filter surface.
 *
 * Collapsed (default): a background-less, end-aligned row of active
 * filter pills followed by a plus button; an empty bar shows only the
 * plus. Expanded: the plus swaps to a close button in the same spot and
 * a full-width {@link SearchInput} overlays the pills, so the reader
 * closes the bar exactly where they opened it. The pills row keeps its
 * size under the overlay (`visibility: hidden`) — no layout shift, and
 * hidden pills leave the tab order while the input is up.
 *
 * The input opens in one of two modes. The plus button opens it empty:
 * committing a non-empty predicate APPENDS a filter to the surrounding
 * context's owned list (filters are AND-combined). A pill's label opens
 * it seeded with that filter's SQL: committing REPLACES the filter in
 * place (position and disabled flag survive). A commit happens only via
 * Enter or the attached Done button, and only after the predicate
 * passes `validate` — a cheap database round-trip that analyzes the
 * predicate exactly as the committed filter would run. A failed attempt
 * stays uncommitted with the database's error shown inline. An empty
 * commit just closes; the close button and Escape discard without
 * committing. Escape with the autocomplete popover open dismisses the
 * popover first; the next one reaches the bar (handled by
 * `SearchInput`).
 *
 * Every pill edit (pause/resume, edit, remove) emits the single
 * operation it is, addressed by the entry's `FilterHandle`; the display
 * list comes back down via `entries`.
 *
 * `size` (default `sm`, matching the timerange trigger; `xs` for dense
 * rows) is one token driving every tier: pill segments, the plus button,
 * the editor input, and its Done/close buttons. Each tier takes its height
 * from `CONTROL_HEIGHT`.
 */
export const FilterBarComponent: ComponentElement<ElementFilterBar> = ({
  entries,
  onFilterAdd,
  onFilterUpdate,
  onFilterRemove,
  getSuggestions,
  validate,
  placeholder = 'Add filter…',
  size: authoredSize = 'sm',
}) => {
  // The bar renders two tiers; narrow the full authored scale here,
  // like every other size-bearing element (toggle, progress).
  const size = authoredSize === '2xs' || authoredSize === 'xs' ? 'xs' : 'sm';
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const open = editor !== null;
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  // Hand focus back to the plus button when the overlay closes, so a
  // keyboard reader lands where the close button just was.
  useEffect(() => {
    if (!open && wasOpenRef.current) {
      addButtonRef.current?.focus();
    }
    wasOpenRef.current = open;
  }, [open]);

  const close = useCallback(() => setEditor(null), []);

  const commitFilter = useCallback(
    (text: string) => {
      if (text !== '') {
        const next = filterFromSQL(text);
        if (editor?.mode === 'edit') {
          // Merge over the entry captured at open so an edit rewrites the
          // predicate and label while leaving `disabled` (and any scope)
          // intact — and address it by handle so a concurrent reorder while
          // the input was open can't retarget the write.
          onFilterUpdate(editor.entry.handle, { ...editor.entry.filter, ...next });
        } else {
          onFilterAdd(next);
        }
      }
      setEditor(null);
    },
    [onFilterAdd, onFilterUpdate, editor],
  );

  const toggleDisabled = useCallback(
    (entry: FilterEntry) => {
      onFilterUpdate(entry.handle, { ...entry.filter, disabled: !entry.filter.disabled });
    },
    [onFilterUpdate],
  );

  // Stable keys so removing a pill unmounts exactly that pill. Index keys
  // would shift the survivors' content into reused DOM nodes, replaying
  // their transitions (a neighbor visibly "animates in" on every removal).
  // Duplicate predicates get an occurrence suffix.
  const pillKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return entries.map(({ filter }) => {
      const identity = filterIdentity(filter);
      const occurrence = seen.get(identity) ?? 0;
      seen.set(identity, occurrence + 1);
      return occurrence === 0 ? identity : `${identity}#${occurrence}`;
    });
  }, [entries]);

  const editingFilter = editor?.mode === 'edit' ? editor.entry.filter : undefined;

  return (
    <Box position="relative" width="100%">
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="flex-start"
        gap="xs"
        wrap="wrap"
        // Reserve the expanded input's height (same size token as the
        // pills) so opening the overlay never shifts surrounding layout.
        minH={CONTROL_HEIGHT[size]}
        visibility={open ? 'hidden' : 'visible'}
      >
        {entries.map((entry, index) => (
          <FilterPill
            key={pillKeys[index]}
            filter={entry.filter}
            size={size}
            onToggleDisabled={() => toggleDisabled(entry)}
            onEdit={() => setEditor({ mode: 'edit', entry })}
            onRemove={() => onFilterRemove(entry.handle)}
          />
        ))}
        <Tooltip openDelay={300} content="Add filter">
          <AttachedButton
            ref={addButtonRef}
            aria-label="Add filter"
            aria-expanded={open}
            size={size}
            px="sm"
            onClick={() => setEditor({ mode: 'add' })}
          >
            <LuPlus />
            Filter
          </AttachedButton>
        </Tooltip>
      </Stack>

      {editor && (
        <Box display="flex" alignItems="center" position="absolute" inset="0">
          <SearchInput
            // Remount per target so switching between add and edits
            // (or between two pills) reseeds the input.
            key={editor.mode === 'edit' ? `edit:${filterIdentity(editor.entry.filter)}` : 'add'}
            initialValue={editingFilter ? filterSQL(editingFilter) : ''}
            onCommit={commitFilter}
            onEscape={close}
            autoFocus
            getSuggestions={getSuggestions}
            validate={validate}
            placeholder={placeholder}
            size={size}
            trailing={({ commit, hasErrors, validating }) => (
              <>
                <AttachedButton
                  size={size}
                  flexShrink={0}
                  disabled={hasErrors || validating}
                  onClick={commit}
                >
                  Done
                </AttachedButton>
                <Tooltip openDelay={300} content="Discard">
                  <AttachedIconButton aria-label="Close filter input" size={size} onClick={close}>
                    <LuX />
                  </AttachedIconButton>
                </Tooltip>
              </>
            )}
          />
        </Box>
      )}
    </Box>
  );
};
