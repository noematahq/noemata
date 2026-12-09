import { useCallback, useEffect, useRef } from 'react';
import { useLoaderData } from '@tanstack/react-router';
import { useCurrentViewRegistry } from '../current_view/use_current_view.ts';
import { buildAgentViewFile } from '../current_view/agent_view_file.ts';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import { NotebookEditor } from './notebook_editor.tsx';
import { NotebookPanelView } from './notebook_panel_view.tsx';
import { useNotebookContext } from './notebook_context.ts';
import { useNotebookList } from './use_notebook_list.ts';

/** Renders the active notebook and the list of workspace notebooks. */
export function NotebookPanel() {
  const notebook = useNotebookContext();
  const list = useNotebookList();
  const { notebook: notebookPanel, lastFocused } = useSidePanelContext();

  // Register the open notebook for agent prompt context.
  const viewRegistry = useCurrentViewRegistry();
  const { working_directory: workingDirectory } = useLoaderData({ from: '/index' });
  const workspaceAbsolutePath = workingDirectory?.absolute_path ?? null;
  const snapshotRef = useRef({
    path: notebook.path,
    title: notebook.title,
    abs: workspaceAbsolutePath,
  });
  useEffect(() => {
    snapshotRef.current = {
      path: notebook.path,
      title: notebook.title,
      abs: workspaceAbsolutePath,
    };
  }, [notebook.path, notebook.title, workspaceAbsolutePath]);
  useEffect(() => {
    viewRegistry.setOpenNotebook(() => {
      const { path, title, abs } = snapshotRef.current;
      return path
        ? {
            title,
            file: buildAgentViewFile({ workspacePath: path, workspaceAbsolutePath: abs }),
          }
        : null;
    });
    return () => viewRegistry.setOpenNotebook(null);
  }, [viewRegistry]);

  const onDeleteAll = useCallback(() => {
    void (async () => {
      await list.deleteAll();
      notebook.reset();
    })();
  }, [list, notebook]);

  return (
    <NotebookPanelView
      title={notebook.title}
      onTitleChange={notebook.setTitle}
      onNew={notebook.create}
      notebooks={list.notebooks}
      listLoading={list.loading}
      listError={list.error}
      onOpenList={list.reload}
      onSelect={notebook.select}
      onDeleteAll={onDeleteAll}
      onClose={notebookPanel.close}
      active={lastFocused === 'notebook'}
    >
      <NotebookEditor
        documentKey={notebook.key}
        documentPath={notebook.path}
        body={notebook.body}
        onChange={notebook.setBody}
        onRegisterApplyExternal={notebook.registerApplyExternal}
      />
    </NotebookPanelView>
  );
}
