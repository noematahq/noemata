import { useContext } from 'react';
import { WorkspaceViewContext, type WorkspaceView } from './workspace_view_context.ts';

/** Returns the publish page's view state. */
export function useWorkspaceView(): WorkspaceView {
  const value = useContext(WorkspaceViewContext);
  if (value === null) {
    throw new Error('useWorkspaceView requires WorkspaceViewProvider.');
  }
  return value;
}
