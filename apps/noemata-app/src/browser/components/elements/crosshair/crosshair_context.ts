import { createContext, useContext, useEffect, useState } from 'react';
import type { BehaviorSubject } from 'rxjs';
import type { BrushOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { ValueRange } from '@noemata/frames/shared/blocks/runtime/range_filter.ts';
import type { ResolvedCrosshairSettings } from '@noemata/frames/shared/blocks/nodes/blocks/crosshair/crosshair_element.ts';

/**
 * The hovered instant shared across every chart in a crosshair scope,
 * in unix milliseconds. A single canonical value; each chart projects it
 * into its own pixel space via its own x-scale. `null` when not hovering.
 */
export interface CursorState {
  time: number;
}

/** An in-progress brush selection, in unix milliseconds. `null` when idle. */
export interface SelectionState {
  start: number;
  end: number;
}

/**
 * Live, ephemeral crosshair state for one dashboard scope. Held entirely in
 * React (never the engine runtime): the cursor changes at pointer-move
 * frequency, so routing it through the reducer/snapshot layer would be pure
 * churn. `cursor$`/`selection$` are stable across the provider's lifetime.
 */
export interface CrosshairContextValue {
  settings: ResolvedCrosshairSettings;
  cursor$: BehaviorSubject<CursorState | null>;
  selection$: BehaviorSubject<SelectionState | null>;
  /**
   * Commit a brushed `[start, end]` range (data space) per the axis's
   * {@link BrushOptions} — the dispatcher resolved by `@block/crosshair`.
   * Present only when a target it can satisfy exists; absent → brushing off.
   */
  commitBrush?: (options: BrushOptions, range: ValueRange) => void;
}

export const CrosshairContext = createContext<CrosshairContextValue | null>(null);

/** The nearest crosshair scope, or `null` when rendered outside any provider. */
export function useCrosshair(): CrosshairContextValue | null {
  return useContext(CrosshairContext);
}

/**
 * Subscribe to a `BehaviorSubject` and re-render on each emission. Used by
 * chart overlays to track the cursor/selection. Only the lightweight overlay
 * re-renders — never the Plot SVG.
 */
export function useObservableValue<T>(subject: BehaviorSubject<T>): T {
  const [value, setValue] = useState<T>(() => subject.getValue());
  useEffect(() => {
    const sub = subject.subscribe(setValue);
    return () => sub.unsubscribe();
  }, [subject]);
  return value;
}
