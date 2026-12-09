import { useMemo } from 'react';
import { useDepthRegistration, useStores } from './top_bar_hooks.ts';

/**
 * Registers whether the page's queries are loading or refetching. The top bar
 * shows a spinner while loading and disables Debug without a registration,
 * unless the debug panel is open. A deeper `TopBarScope` takes precedence.
 */
export function TopBarDebug({ loading }: { loading: boolean }) {
  const control = useMemo(() => ({ loading }), [loading]);
  useDepthRegistration(useStores().debug, control);
  return null;
}
