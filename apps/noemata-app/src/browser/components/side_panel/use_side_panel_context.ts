import { useContext } from 'react';
import { SidePanelContext } from './side_panel_context.ts';
import type { SidePanelContextValue } from './side_panel_types.ts';

/**
 * Returns the nearest `SidePanelProvider`'s context value.
 *
 * Named `use_side_panel_context` so the Storybook mock plugin automatically
 * swaps it for `__mocks__/use_side_panel_context.ts` in stories.
 */
export function useSidePanelContext(): SidePanelContextValue {
  const ctx = useContext(SidePanelContext);
  if (!ctx) {
    throw new Error('useSidePanelContext must be used within a SidePanelProvider');
  }
  return ctx;
}
