import { createContext } from 'react';
import type { InspectSelection, InspectSelectionEntry } from './inspect_selection.ts';

export interface InspectSelectionValue {
  selection: InspectSelection;
  /** Apply a click on a block; see `selectInspectEntry`. */
  select: (entry: InspectSelectionEntry, at: { x: number; y: number }, additive: boolean) => void;
  /** Apply a right-click on a block; see `openInspectMenu`. */
  openMenu: (entry: InspectSelectionEntry, at: { x: number; y: number }) => void;
  /** Drop the boundary `id` from the selection, e.g. when it unmounts. */
  remove: (id: string) => void;
}

/**
 * The inspect-mode selection shared by every boundary under one
 * `InspectModeProvider`. The context value is `null` outside a provider.
 */
export const InspectSelectionContext = createContext<InspectSelectionValue | null>(null);
