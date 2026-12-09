import { useCallback } from 'react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import { filterFromSQL } from '@noemata/frames/shared/blocks/runtime/filter_context.ts';
import type { ElementSearch } from '@noemata/frames/shared/blocks/nodes/blocks/search/search_element.ts';
import { SearchInput } from './search_input.tsx';

/**
 * `@element/search` — a thin commit-semantics wrapper around the shared
 * {@link SearchInput}. Enter writes ONE filter into the surrounding
 * context via `onFilterChange` and leaves the input as-is so the typed
 * text remains the visible representation of the active filter. Empty
 * Enter removes the bar's own filter, and only that one.
 */
export const SearchComponent: ComponentElement<ElementSearch> = ({
  onFilterChange,
  getSuggestions,
  validate,
  placeholder,
}) => {
  const onCommit = useCallback(
    (text: string) => {
      onFilterChange(text === '' ? undefined : filterFromSQL(text));
    },
    [onFilterChange],
  );

  return (
    <SearchInput
      onCommit={onCommit}
      getSuggestions={getSuggestions}
      validate={validate}
      placeholder={placeholder}
    />
  );
};
