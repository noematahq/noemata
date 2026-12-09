import { createContext, useContext, type ReactNode } from 'react';

/**
 * The reduced cell outputs for a Markdown document, in fence order. A
 * `notebook_block` node view reads its own output by index — the same positional
 * mapping the engine uses for `@element/md`'s `children`.
 */
export const CellsContext = createContext<readonly ReactNode[]>([]);

/** The reduced output for the cell at `index`, or null if absent. */
export function useCellOutput(index: number): ReactNode {
  return useContext(CellsContext)[index] ?? null;
}
