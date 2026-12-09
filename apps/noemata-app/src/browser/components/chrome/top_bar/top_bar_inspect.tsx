import { useMemo } from 'react';
import { useDepthRegistration, useStores } from './top_bar_hooks.ts';

/**
 * Registers the page's inspect-mode state for the top bar. The button is
 * disabled without a registration. A deeper `TopBarScope` takes precedence.
 */
export function TopBarInspect({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const control = useMemo(() => ({ active, onToggle }), [active, onToggle]);
  useDepthRegistration(useStores().inspect, control);
  return null;
}
