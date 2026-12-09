import type {
  SQLCompletionSuggestionRequest,
  SQLValidationResult,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import type { Filter } from '@noemata/frames/shared/blocks/runtime/filter_context.ts';

/**
 * Props the search element receives from its reducer.
 *
 * Write-only: there's no `filters` snapshot. {@link onFilterChange}
 * is the single channel by which the bar updates the surrounding
 * `FilterContext` — on Enter the bar calls it with the committed
 * filter, or `undefined` for an empty input.
 *
 * {@link getSuggestions} and {@link validate} are dialect-agnostic
 * callbacks the reducer assembles around the frame's `DBViewMetadata`
 * and database engine (`validate` round-trips the predicate as a
 * `LIMIT 0` probe at commit time). The element calls them; it doesn't
 * know about ClickHouse, view tables, or any wrapping the reducer
 * applies under the hood.
 */
type ElementSearchInput = {
  /** The committed filter, or `undefined` when the input is empty. */
  onFilterChange: (next: Filter | undefined) => void;
  getSuggestions: (
    request: SQLCompletionSuggestionRequest,
    options: { signal: AbortSignal },
  ) => Promise<SuggestionResult>;
  validate: (input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>;
  placeholder?: string;
};

export type ElementSearch = {
  '@element/search': ElementSearchInput;
};
