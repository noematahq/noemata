import { useContext } from 'react';
import { InspectModeContext } from './inspect_mode_context.tsx';

/**
 * The handler that opens the inspected block in the debug panel (by its readable
 * `nodeId`), or `undefined` when no debug-panel host is present (Storybook,
 * headless). Supplied by the page via {@link InspectModeProvider}.
 */
export function useInspectOpenInDebug(): ((nodeId: string) => void) | undefined {
  return useContext(InspectModeContext).openInDebug;
}
