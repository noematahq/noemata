import { createContext, useContext } from 'react';
import type { Notebook } from './use_notebook.ts';

/** Notebook state and editing operations exposed to the side panel. */
export const NotebookContext = createContext<Notebook | null>(null);

export function useNotebookContext(): Notebook {
  const notebook = useContext(NotebookContext);
  if (!notebook) {
    throw new Error('useNotebookContext must be used within a NotebookSessionProvider');
  }
  return notebook;
}
