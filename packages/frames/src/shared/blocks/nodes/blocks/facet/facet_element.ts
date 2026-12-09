import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';

/**
 * Element output for `@element/facet` — an always-visible multi-select value
 * list, rendered as checkbox rows under an optional header. When `setInput` is
 * present the list is searchable: a text input renders above the rows and the
 * reducer re-queries the values for the typed prefix.
 *
 * The reducer resolves the values, selection binding, search text, and display
 * cap before handing them here — currently selected values are always included
 * in `options`, even when they fall outside the search/cap. Options arrive
 * already resolved, so resolution state surfaces inline via `loading`/`error`.
 */
type ElementFacetInput = {
  title?: string;
  selected: string[];
  /** Absent when the selection binding is read-only — the rows render disabled. */
  setSelected?: StateSetter<string[]>;
  options: Array<{ title: string }>;
  /** Option titles are resolving. */
  loading: boolean;
  /** Resolving the options failed; the list surfaces the message. */
  error?: Error;
  /** Current search text. Present together with {@link setInput} when searchable. */
  input?: string;
  /** Writer for the search text. Its presence makes the list render a search input. */
  setInput?: StateSetter<string>;
  /** Placeholder for the search input. */
  placeholder?: string;
};

export type ElementFacet = {
  '@element/facet': ElementFacetInput;
};
