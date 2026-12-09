import { useMemo } from 'react';
import { useDrawerEntries } from './drawer_store_context.tsx';

/** Geometry of one panel within the drawer cascade. */
export interface DrawerCascadeLayout {
  /**
   * Distance between the cascade's right edge and this panel's right edge —
   * the combined width of every drawer stacked on top of this one.
   */
  rightOffset: string;
  /** Combined width of every open drawer; the cascade container's width. */
  cascadeWidth: string;
  /** True when no deeper drawer is open, i.e. this panel has focus. */
  isTopmost: boolean;
}

/**
 * Sums CSS lengths without interpreting them, so panel widths stay expressed in
 * whatever unit the size token uses.
 */
function sumWidths(widths: readonly string[]): string {
  return widths.length > 0 ? `calc(${widths.join(' + ')})` : '0px';
}

/**
 * Lays the panel at `depth` out against the cascade's right edge by summing the
 * widths on either side of it. Panels are sized independently, so a slot index
 * says nothing about how far from that edge the slot sits.
 *
 * `widths` are the open drawers' panel widths ordered by slot. `ownWidth` is
 * passed separately rather than read out of `widths` because a drawer registers
 * itself in an effect: on its first render the store does not know it yet.
 */
export function getDrawerCascadeLayout(
  widths: readonly string[],
  depth: number,
  ownWidth: string,
): DrawerCascadeLayout {
  const above = widths.slice(depth + 1);

  return {
    rightOffset: sumWidths(above),
    cascadeWidth: sumWidths([...widths.slice(0, depth), ownWidth, ...above]),
    // Strict equality, not `>=`: a drawer that has rendered but not yet
    // registered must not claim the top slot from its parent, or both would
    // handle the same Escape keypress.
    isTopmost: depth === widths.length - 1,
  };
}

/**
 * Cascade geometry for the drawer at `depth`, recomputed whenever a drawer
 * opens, closes, or changes size.
 */
export function useDrawerCascadeLayout(depth: number, ownWidth: string): DrawerCascadeLayout {
  const entries = useDrawerEntries();

  return useMemo(
    () =>
      getDrawerCascadeLayout(
        entries.map((entry) => entry.width),
        depth,
        ownWidth,
      ),
    [entries, depth, ownWidth],
  );
}
