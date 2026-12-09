import { NotebookContext } from './notebook_context.ts';
import { useNotebook } from './use_notebook.ts';

/**
 * Owns notebook state, editing, autosave, and reconciliation of external edits.
 * This provider stays mounted when the side panel closes, preserving the session.
 */
export function NotebookSessionProvider({ children }: { children: React.ReactNode }) {
  const notebook = useNotebook();
  return <NotebookContext.Provider value={notebook}>{children}</NotebookContext.Provider>;
}
