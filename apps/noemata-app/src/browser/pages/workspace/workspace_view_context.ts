import { createContext } from 'react';

/**
 * The publish page's view state: listed paths, the open row, open tree rows,
 * selected rows, and open sections.
 */
export interface WorkspaceView {
  /** The workspace's file paths, or `null` before the first listing. */
  paths: readonly string[] | null;
  /** The publish page's path whose difference is shown, or `null` when none is. */
  openPath: string | null;
  setOpenPath(path: string | null): void;
  /** Whether each row of the publish page's Changes tree is open, by key. A row absent here uses its default. */
  openRows: ReadonlyMap<string, boolean>;
  setOpenRows(rows: ReadonlyMap<string, boolean>): void;
  /** The publish page's paths ticked for a bulk action. */
  chosen: ReadonlySet<string>;
  setChosen(update: (previous: ReadonlySet<string>) => ReadonlySet<string>): void;
  /** Whether a publish page section is open, by its title. A section absent here uses its default. */
  sections: ReadonlyMap<string, boolean>;
  setSectionOpen(title: string, open: boolean): void;
}

export const WorkspaceViewContext = createContext<WorkspaceView | null>(null);
