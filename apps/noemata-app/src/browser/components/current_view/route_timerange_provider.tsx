import { useCallback, useMemo, useState } from 'react';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { sameJsonValue } from '@noemata/std/same_json_value.ts';
import { RouteTimerangeContext } from './route_timerange_context.ts';

/**
 * Provides {@link RouteTimerangeContext}. An unchanged default keeps the
 * context value stable when a route resolves again.
 */
export function RouteTimerangeProvider({ children }: { children: React.ReactNode }) {
  const [defaultTimerange, setState] = useState<ExprTimerangeInput | null>(null);
  const setDefaultTimerange = useCallback((next: ExprTimerangeInput | null) => {
    setState((previous) => (sameJsonValue(previous, next) ? previous : next));
  }, []);
  const value = useMemo(
    () => ({ defaultTimerange, setDefaultTimerange }),
    [defaultTimerange, setDefaultTimerange],
  );
  return <RouteTimerangeContext.Provider value={value}>{children}</RouteTimerangeContext.Provider>;
}
