import { createContext } from 'react';
import type { AgentView, AgentViewFile } from '@noemata/specs/api/agent/agent_view.ts';

export type { AgentView };

/** The notebook open in the side panel. */
export interface OpenNotebook {
  /** The notebook's title; empty when it has none. */
  title: string;
  file: AgentViewFile;
}

/** Returns the notebook title, or its folder name when the title is empty. */
function notebookViewTitle({ title, file }: OpenNotebook): string {
  if (title.trim()) {
    return title;
  }
  const segments = file.workspace_path.split('/').filter(Boolean);
  const last = segments.pop();
  return (last === 'index.md' ? segments.pop() : last) ?? file.workspace_path;
}

/** Returns the view for an open side-panel notebook when no route view exists. */
function openNotebookView(notebook: OpenNotebook): AgentView {
  return {
    title: notebookViewTitle(notebook),
    path: notebook.file.workspace_path,
    frame: null,
    file: null,
    open_notebook: notebook.file,
    context: null,
    meta: [],
  };
}

interface CurrentViewEntry {
  depth: number;
  view: AgentView | null;
}

/** Stores registered views and the open notebook for the agent prompt. */
export class CurrentViewRegistry {
  readonly #entries = new Map<symbol, CurrentViewEntry>();
  #openNotebook: (() => OpenNotebook | null) | null = null;

  set(id: symbol, entry: CurrentViewEntry): void {
    this.#entries.set(id, entry);
  }

  delete(id: symbol): void {
    this.#entries.delete(id);
  }

  /** Sets the provider for the open notebook. `current()` reads the provider. */
  setOpenNotebook(provider: (() => OpenNotebook | null) | null): void {
    this.#openNotebook = provider;
  }

  /**
   * Returns the deepest registered view with metadata from every registered
   * view. The last registered view wins when depths match. Returns the open
   * notebook when no route view exists, or `null` when neither is open.
   */
  current(): AgentView | null {
    const openNotebook = this.#openNotebook?.() ?? null;
    const views = [...this.#entries.values()]
      .filter((entry): entry is { depth: number; view: AgentView } => entry.view !== null)
      .sort((a, b) => a.depth - b.depth);
    if (views.length === 0) {
      return openNotebook ? openNotebookView(openNotebook) : null;
    }
    // Stable sorting keeps registration order for equal depths. The last entry
    // is deepest; `flatMap` preserves the metadata order from outer to inner.
    const deepest = views[views.length - 1]!.view;
    const meta = views.flatMap((entry) => entry.view.meta);
    return { ...deepest, meta, open_notebook: openNotebook?.file ?? null };
  }
}

/** Registry shared by the current view provider and its scopes. */
export const CurrentViewRegistryContext = createContext<CurrentViewRegistry | null>(null);

/** Nesting depth of the current view scope. */
export const CurrentViewDepthContext = createContext(0);
