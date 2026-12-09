import { useCallback, useEffect, useState } from 'react';
import { textContents } from '@noemata/cwd/file_system';
import type { EditorWorkingDirectory } from '../../workspace/editor_working_directory.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import {
  parseNotebook,
  notebookName,
  NOTEBOOK_DIR,
  NOTEBOOK_GLOB,
  NOTEBOOK_ALL_GLOB,
} from './notebook_storage.ts';

export interface NotebookSummary {
  path: string;
  /** Frontmatter title, falling back to the filename slug when untitled. */
  label: string;
  /** Last-saved time from frontmatter, if the file carries one. */
  updated?: Date;
}

export interface NotebookList {
  notebooks: NotebookSummary[];
  loading: boolean;
  error: string | undefined;
  /** Re-read the directory now (also runs on mount and on workspace changes). */
  reload(): void;
  /** Hard-delete every notebook file. */
  deleteAll(): Promise<void>;
}

async function listNotebooks(workspace: EditorWorkingDirectory): Promise<NotebookSummary[]> {
  const found = await workspace.find({ patterns: [NOTEBOOK_GLOB] });
  const paths = found.items.map((item) => item.entry.path);
  if (paths.length === 0) {
    return [];
  }
  const reads = await workspace.bulk(
    paths.map((path) => ({ read: { path } })),
    false,
  );
  const summaries = reads.flatMap((result, index): NotebookSummary[] => {
    if (!('success' in result) || !('read' in result.success)) {
      return [];
    }
    const path = paths[index];
    const { title, updated } = parseNotebook(textContents(result.success.read.contents));
    const parsed = updated ? new Date(updated) : undefined;
    return [
      {
        path,
        label: title.trim() || notebookName(path),
        updated: parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined,
      },
    ];
  });
  // Most-recently-updated first; files without a timestamp sort last, then by label.
  return summaries.sort((a, b) => {
    const at = a.updated?.getTime() ?? -Infinity;
    const bt = b.updated?.getTime() ?? -Infinity;
    return bt - at || a.label.localeCompare(b.label);
  });
}

/**
 * The workspace's notebooks, kept live: re-read on mount and whenever a file
 * under {@link NOTEBOOK_DIR} changes (agent edits, other tabs, deletes). Each
 * summary carries the frontmatter title (or the slug when untitled) for the
 * picker.
 */
export function useNotebookList(): NotebookList {
  const { workingDirectory: workspace } = useWorkspaceContext();
  const [notebooks, setNotebooks] = useState<NotebookSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // Initial read + live re-read on any change under the notebook directory.
  // State is only set in the promise callbacks (never synchronously in the
  // effect body), the accepted shape for async-load effects in this codebase.
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      listNotebooks(workspace).then(
        (list) => {
          if (!cancelled) {
            setNotebooks(list);
            setError(undefined);
          }
        },
        (e: unknown) => {
          if (!cancelled) {
            setError(e instanceof Error ? e.message : String(e));
          }
        },
      );
    };
    refresh();
    const unsubscribe = workspace.subscribe({ patterns: [`${NOTEBOOK_DIR}/**`] }, refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [workspace]);

  const reload = useCallback(() => {
    setLoading(true);
    listNotebooks(workspace)
      .then(
        (list) => {
          setNotebooks(list);
          setError(undefined);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setLoading(false));
  }, [workspace]);

  const deleteAll = useCallback(async () => {
    // Glob every file under the notebook folders so siblings of `index.md` go too.
    const found = await workspace.find({ patterns: [NOTEBOOK_ALL_GLOB] });
    if (found.items.length > 0) {
      await workspace.bulk(
        found.items.map((item) => ({
          delete: { path: item.entry.path, condition: { always: {} } },
        })),
        true,
      );
    }
    reload();
  }, [workspace, reload]);

  return { notebooks, loading, error, reload, deleteAll };
}
