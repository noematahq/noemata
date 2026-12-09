import type { FileFrame } from '../store/file_frame.ts';
import type { WorkflowNode } from './workflow_node.ts';

/** One named workflow discovered in the frame tree — see `FrameStore.listWorkflows`. */
export interface WorkflowEntry {
  /** Stable ref: `<workspace path>#<name>` — the identity claims and journal rows carry. */
  ref: string;
  name: string;
  /** Workspace path of the defining `*.workflows.json` file. */
  path: string;
  /** Whether the defining file is in a local directory. */
  local: boolean;
  /** The host frame and frame, or `null` for a workflow without a host frame. */
  fileFrame: FileFrame | null;
  /** The resolved workflow, as the store's workflow file cache holds it. */
  resolved: WorkflowNode;
}

export interface WorkflowListing {
  entries: WorkflowEntry[];
  /**
   * Errors grouped by file path. Files that fail to load have no entries.
   * Workflows that fail to resolve are absent and reported as
   * `CatalogEntryError`; other workflows in the file are listed.
   */
  errors: Map<string, Error[]>;
}
