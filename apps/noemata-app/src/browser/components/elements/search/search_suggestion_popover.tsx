import { Box, Text } from '@chakra-ui/react';
import { TypeaheadList } from '../../typeahead/typeahead_list.tsx';
import { TypeaheadEmptyState, TypeaheadStatusBanner } from '../../typeahead/typeahead_status.tsx';
import { typeaheadListSnapHeight } from '../../typeahead/typeahead_row_metrics.ts';
import { SuggestionRow } from './search_suggestion_row.tsx';
import type { Suggestion, SQLValidationError } from './search_types.ts';

interface SuggestionPopoverProps {
  /** Stable id prefix; rows get `${listboxId}-option-${index}`. */
  listboxId: string;
  suggestions: ReadonlyArray<Suggestion>;
  prefix: string;
  highlighted: number;
  isLoading: boolean;
  errorMessage?: string;
  rangelessErrors: ReadonlyArray<SQLValidationError>;
  onSelect: (index: number) => void;
}

/**
 * Inner content of the suggestion popover — the list of rows plus an
 * optional error footer. Position-agnostic: rendered inside a Chakra
 * `Popover.Content` by `SearchComponent`, which handles placement,
 * auto-flip, and width-pinning to the input.
 *
 * Renders two regions in stack order:
 * 1. The suggestion rows. Stale rows stay rendered during loading so
 *    the user keeps their place during fast typing — the live loading
 *    indicator lives in the bar itself ({@link TypeaheadLoadingIndicator})
 *    to avoid two indicators competing. With no rows, a
 *    {@link TypeaheadEmptyState} shows the loading/empty placeholder.
 * 2. A {@link TypeaheadStatusBanner} footer with the fetch error message
 *    (if any) and any validation errors that don't carry a range and so
 *    can't be drawn as inline squiggles. Always pinned to the bottom so
 *    the rows above stay visible — consistent with the option dropdown
 *    and command palette.
 */
export function SuggestionPopover({
  listboxId,
  suggestions,
  prefix,
  highlighted,
  isLoading,
  errorMessage,
  rangelessErrors,
  onSelect,
}: SuggestionPopoverProps) {
  const hasBanner = Boolean(errorMessage) || rangelessErrors.length > 0;

  return (
    <>
      {suggestions.length === 0 ? (
        <Box role="listbox" id={listboxId}>
          {/* "Loading…" while fetching; "No results" when a fetch genuinely
              returned nothing. On error the banner below carries the message, so
              skip the misleading "No results" row. */}
          {(isLoading || !errorMessage) && (
            <TypeaheadEmptyState isLoading={isLoading} emptyLabel="No results" />
          )}
        </Box>
      ) : (
        <TypeaheadList
          id={listboxId}
          overflowY="auto"
          scrollSnapType="y mandatory"
          css={{ maxHeight: typeaheadListSnapHeight('compact') }}
        >
          {suggestions.map((suggestion, i) => (
            <SuggestionRow
              key={`${suggestion.kind}-${suggestion.label}-${i}`}
              id={`${listboxId}-option-${i}`}
              suggestion={suggestion}
              prefix={prefix}
              isHighlighted={i === highlighted}
              onSelect={() => onSelect(i)}
            />
          ))}
        </TypeaheadList>
      )}

      {hasBanner && (
        <TypeaheadStatusBanner>
          {errorMessage && (
            <Text textStyle="xs" color="fg.error" truncate title={errorMessage}>
              {errorMessage}
            </Text>
          )}
          {rangelessErrors.map((error, i) => (
            <Text
              key={i}
              textStyle="xs"
              color={error.severity === 'error' ? 'fg.error' : 'fg.warning'}
              truncate
              title={error.message}
            >
              {error.message}
            </Text>
          ))}
        </TypeaheadStatusBanner>
      )}
    </>
  );
}
