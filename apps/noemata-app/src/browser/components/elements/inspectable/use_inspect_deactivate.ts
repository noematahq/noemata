import { useContext } from 'react';
import { InspectModeContext } from './inspect_mode_context.tsx';

/**
 * The handler that turns inspect mode off, or `undefined` when no host provides
 * one (Storybook, headless). Invoked once an inspect action runs, so picking an
 * action exits inspect mode. Supplied by the page via {@link InspectModeProvider}.
 */
export function useInspectDeactivate(): (() => void) | undefined {
  return useContext(InspectModeContext).deactivate;
}
