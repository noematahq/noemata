import type {
  SQLCompletionSuggestionRequest,
  SQLValidationResult,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import type {
  Filter,
  FilterEntry,
  FilterHandle,
} from '@noemata/frames/shared/blocks/runtime/filter_context.ts';
import { type Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Props the filter-bar element receives from its reducer.
 *
 * Unlike `@element/search`, the bar is a display surface too:
 * {@link entries} is the live snapshot of the surrounding context's
 * OWNED filters (predefined seeds, manual additions, and anything a
 * sibling block registered), each paired with its stable
 * {@link FilterHandle}, and each edit goes back as the single operation
 * it is — {@link onFilterAdd}, {@link onFilterUpdate},
 * {@link onFilterRemove} — addressed by that handle, never by position.
 *
 * Addressing by handle rather than index is load-bearing: a sibling on
 * the same context (a `@block/field_filter` re-registering on a selection
 * change) reorders the entry list, so an index captured at render — or at
 * editor-open — no longer names the row the reader is acting on. The
 * handle names it regardless of reordering, and a handle for a row that
 * was concurrently removed degrades to a safe no-op rather than hitting a
 * neighbour.
 *
 * {@link getSuggestions} and {@link validate} are the same
 * dialect-agnostic callbacks `@element/search` receives (see
 * `useSearchSuggestions`); they drive the expanded add-filter input.
 * `validate` is a commit-time database round-trip — the input calls it
 * when the reader confirms (Done/Enter), not per keystroke.
 */
type ElementFilterBarInput = {
  /** The context's owned filters, each with the handle that names it. */
  entries: ReadonlyArray<FilterEntry>;
  /** Register a new filter, appended after the existing ones. */
  onFilterAdd: (filter: Filter) => void;
  /** Replace the filter named by `handle` in place, keeping its position. */
  onFilterUpdate: (handle: FilterHandle, filter: Filter) => void;
  /** Drop the filter named by `handle`. */
  onFilterRemove: (handle: FilterHandle) => void;
  getSuggestions: (
    request: SQLCompletionSuggestionRequest,
    options: { signal: AbortSignal },
  ) => Promise<SuggestionResult>;
  validate: (input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>;
  placeholder?: string;
  /**
   * Authored control size, forwarded verbatim — the component narrows
   * it to the bar's rendered tiers (`xs` 32px / `sm` 36px), like every
   * other size-bearing element.
   */
  size?: Size;
};

export type ElementFilterBar = {
  '@element/filter_bar': ElementFilterBarInput;
};
