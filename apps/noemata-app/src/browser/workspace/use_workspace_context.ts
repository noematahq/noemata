import { useContext } from 'react';
import { WorkspaceContext } from './workspace_context.ts';
import type { WorkspaceContextValue } from './workspace_types.ts';

/**
 * Returns the nearest `WorkspaceProvider`'s context value.
 *
 * Named `use_workspace_context` so the Storybook mock plugin automatically
 * swaps it for `__mocks__/use_workspace_context.ts` in stories.
 */
export function useWorkspaceContext(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspaceContext must be used within a WorkspaceProvider');
  }
  return ctx;
}
