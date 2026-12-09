import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { BehaviorSubject } from 'rxjs';
import type { BrushOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { ValueRange } from '@noemata/frames/shared/blocks/runtime/range_filter.ts';
import type { ResolvedCrosshairSettings } from '@noemata/frames/shared/blocks/nodes/blocks/crosshair/crosshair_element.ts';
import {
  CrosshairContext,
  type CrosshairContextValue,
  type CursorState,
  type SelectionState,
} from './crosshair_context.ts';

export interface CrosshairProviderProps {
  settings: ResolvedCrosshairSettings;
  commitBrush?: (options: BrushOptions, range: ValueRange) => void;
  children: ReactNode;
}

/**
 * Establishes a crosshair scope. Charts below share one cursor + selection
 * and one set of settings. Nesting a provider shadows the outer scope for
 * its subtree — that's how an authored `@block/crosshair` overrides the
 * page default. `cursor$`/`selection$` are created once (lazy `useState`) so
 * they stay stable across re-renders.
 */
export function CrosshairProvider({ settings, commitBrush, children }: CrosshairProviderProps) {
  const [cursor$] = useState(() => new BehaviorSubject<CursorState | null>(null));
  const [selection$] = useState(() => new BehaviorSubject<SelectionState | null>(null));

  const value = useMemo<CrosshairContextValue>(
    () => ({ settings, cursor$, selection$, commitBrush }),
    [settings, commitBrush, cursor$, selection$],
  );

  return <CrosshairContext.Provider value={value}>{children}</CrosshairContext.Provider>;
}
