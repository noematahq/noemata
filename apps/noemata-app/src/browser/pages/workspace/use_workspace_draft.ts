import { useContext } from 'react';
import {
  WorkspaceDraftContext,
  type WorkspaceDraftContextValue,
} from './workspace_draft_context.ts';

/** Returns the draft shared by the workspace pages, the editor panel, and the top bar. */
export function useWorkspaceDraft(): WorkspaceDraftContextValue {
  const value = useContext(WorkspaceDraftContext);
  if (value === null) {
    throw new Error('useWorkspaceDraft requires WorkspaceDraftProvider.');
  }
  return value;
}
