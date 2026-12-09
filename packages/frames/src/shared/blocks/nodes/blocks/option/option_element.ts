import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import { type BlockOptionDisplay } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import type {
  Height,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** A resolved option item as the element receives it. */
export type ElementOptionItem = {
  /** Selection key. */
  value: string;
  /** Display text; the label falls back to `value`. */
  title?: string;
  /** Lucide icon (kebab-case). */
  icon?: string;
};

type ElementOptionInput = {
  placeholder?: string;
  /** Placeholder for the search input specifically (searchable object form). */
  searchPlaceholder?: string;
  /**
   * Names the empty selection (clearable object form) — shown as a value, not
   * a muted prompt, while nothing is selected.
   */
  emptyLabel?: string;
  multiple: boolean;
  selected: string | string[];
  /** Absent when the selection binding is read-only — the control disables. */
  setSelected?: StateSetter<string | string[]>;
  /** Block-owned search text; drives `_search` for lazy options. */
  input: string;
  setInput: StateSetter<string>;
  options: ElementOptionItem[];
  /**
   * How typing in the trigger behaves: `none` keeps it read-only (clicking
   * only opens the list), `client` filters the resolved options locally (a
   * sync source), `external` leaves filtering to the lazy options expression
   * reacting to the `_search` binding.
   */
  search: 'none' | 'client' | 'external';
  /** Show a clear affordance that resets the selection. */
  clearable: boolean;
  /** Closed-trigger rendering; `icon_only` forces `search: 'none'`. */
  display: BlockOptionDisplay;
  /**
   * Option items are resolving — eagerly by default; `lazy` options only
   * resolve while the dropdown is open (the last resolved list is retained
   * after close).
   */
  loading: boolean;
  /** Resolving the options failed; the dropdown surfaces the message. */
  error?: Error;
  open: boolean;
  setOpen: StateSetter<boolean>;
  width?: Width;
  height?: Height;
  /** Resolved inner padding around the control. */
  padding?: Spacing;
};

export type ElementOption = {
  '@element/option': ElementOptionInput;
};
