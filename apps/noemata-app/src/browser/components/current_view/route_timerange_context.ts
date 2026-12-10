import { createContext } from 'react';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';

export interface RouteTimerangeContextValue {
  /**
   * The main content route's `settings.default_timerange`, or the built-in
   * range when its frame chain declares none. `null` on the home page and
   * Markdown pages outside a frame.
   */
  defaultTimerange: ExprTimerangeInput | null;
  setDefaultTimerange(defaultTimerange: ExprTimerangeInput | null): void;
}

/**
 * Stores the main content route's default timerange for links that carry the
 * range shown on the page.
 */
export const RouteTimerangeContext = createContext<RouteTimerangeContextValue | null>(null);
