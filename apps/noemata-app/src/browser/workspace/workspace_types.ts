import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import type { File } from '@noemata/cwd/file_system';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { FrameCatalog } from '@noemata/frames/shared/store/frame_catalog.ts';
import type { FrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { EditorWorkingDirectory } from './editor_working_directory.ts';

/**
 * In-memory files and overlays that a route adds to its workspace.
 * The render route uses this for `noemata screenshot --page`.
 */
export interface WorkspaceInjection {
  /** Whole files, which replace the workspace's file at the same path. */
  files: readonly File[];
  /** Overlay texts by overlay path, applied after the workspace's own overlays. */
  overlays: ReadonlyMap<string, string>;
}

/** Public API exposed by `useWorkspaceContext()`. */
export interface WorkspaceContextValue {
  /** Checks, sets, and deletes credentials selected by secret declarations. */
  credentials: CredentialClient;
  /** The working directory as the editing surfaces use it: reads refresh first, writes go to the draft layer. */
  workingDirectory: EditorWorkingDirectory;
  /** The working directory beneath `workingDirectory` and `frameStore`. A command that writes files mutates it. */
  directory: LayeredWorkingDirectory;
  frameStore: FrameStore;
  /**
   * Selector for the deployment revision that the workspace reads beneath the
   * user's draft.
   */
  revision(): DeploymentRevisionSelector;
  /**
   * Lists the paths of the deployment at `revision`, from the browser's cache
   * of revision listings when it holds that revision. It is `null` for a
   * deployment without revisions, which has no deployment layer.
   */
  listRevision: ((revision: string, signal: AbortSignal) => Promise<string[]>) | null;
  /** Searchable listing of the workspace's frames (e.g. for cell frame pickers). */
  frameCatalog: FrameCatalog;
  /**
   * Renders frame/page titles, holding the templates it compiles. Scoped here
   * because the titles come from this workspace's frames, so its cache should
   * live and die with them.
   */
  frameTitles: FrameTitleRenderer;
}
