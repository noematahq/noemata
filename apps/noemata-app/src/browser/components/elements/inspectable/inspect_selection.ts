import type {
  CapturedStandaloneBlock,
  StandaloneBlockMode,
} from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import type { InspectActionHosts } from './inspect_action.ts';

/** One selected block in inspect mode. */
export interface InspectSelectionEntry {
  /** Identifies the boundary that rendered the block, unique on the page. */
  id: string;
  /**
   * Captures the block as a standalone block in `mode`, or returns `null` when
   * the block has no authored source.
   */
  capture: (mode: StandaloneBlockMode) => CapturedStandaloneBlock | null;
  /** The boundary's wrapper, which spans the block's rendered extent. */
  element: HTMLElement;
  /** The actions for this block alone, shown while it is the only selection. */
  hosts: InspectActionHosts;
}

/** The blocks selected in inspect mode, in the order they were selected. */
export interface InspectSelection {
  entries: readonly InspectSelectionEntry[];
  /** Viewport point the actions menu is anchored at, or `null` while it is closed. */
  menuAt: { x: number; y: number } | null;
}

export const EMPTY_INSPECT_SELECTION: InspectSelection = { entries: [], menuAt: null };

/**
 * Returns the selection after a click on `entry` at viewport point `at`.
 * A plain click selects only that block and opens the menu at `at`. Clicking
 * the sole selected block clears the selection. Holding ⌘, Ctrl, or Shift
 * toggles the clicked block and closes the menu; see {@link openInspectMenu}
 * for the menu on a selection of several blocks.
 */
export function selectInspectEntry(
  selection: InspectSelection,
  entry: InspectSelectionEntry,
  at: { x: number; y: number },
  additive: boolean,
): InspectSelection {
  const selected = selection.entries.some((other) => other.id === entry.id);
  if (!additive) {
    return selected && selection.entries.length === 1
      ? EMPTY_INSPECT_SELECTION
      : { entries: [entry], menuAt: at };
  }
  const entries = selected
    ? selection.entries.filter((other) => other.id !== entry.id)
    : [...selection.entries, entry];
  return entries.length === 0 ? EMPTY_INSPECT_SELECTION : { entries, menuAt: null };
}

/**
 * Returns the selection after a right-click on `entry` at viewport point `at`.
 * The menu opens at `at` for the whole selection when `entry` is selected,
 * and for `entry` alone otherwise.
 */
export function openInspectMenu(
  selection: InspectSelection,
  entry: InspectSelectionEntry,
  at: { x: number; y: number },
): InspectSelection {
  const selected = selection.entries.some((other) => other.id === entry.id);
  return { entries: selected ? selection.entries : [entry], menuAt: at };
}

/** Removes boundary `id` from the selection and closes the menu if no blocks remain. */
export function removeInspectEntry(selection: InspectSelection, id: string): InspectSelection {
  if (!selection.entries.some((entry) => entry.id === id)) {
    return selection;
  }
  const entries = selection.entries.filter((entry) => entry.id !== id);
  return entries.length === 0 ? EMPTY_INSPECT_SELECTION : { ...selection, entries };
}
