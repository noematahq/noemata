import { useContext } from 'react';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { RouteTimerangeContext } from './route_timerange_context.ts';

/**
 * Returns the main content route's default timerange, or `null` outside the
 * {@link RouteTimerangeProvider}.
 */
export function useRouteTimerangeDefault(): ExprTimerangeInput | null {
  return useContext(RouteTimerangeContext)?.defaultTimerange ?? null;
}

/** Returns the setter for the main content route's default timerange. */
export function useSetRouteTimerangeDefault(): (
  defaultTimerange: ExprTimerangeInput | null,
) => void {
  const ctx = useContext(RouteTimerangeContext);
  if (!ctx) {
    throw new Error('Expected RouteTimerangeProvider to be defined.');
  }
  return ctx.setDefaultTimerange;
}
