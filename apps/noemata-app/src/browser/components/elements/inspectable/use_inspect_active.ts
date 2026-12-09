import { useContext } from 'react';
import { InspectModeContext } from './inspect_mode_context.tsx';

/**
 * Whether inspect mode is active. Defaults to `false` when no provider is
 * present (Storybook, headless), so an inspectable renders transparently.
 */
export function useInspectActive(): boolean {
  return useContext(InspectModeContext).active;
}
