import { useWorkspacePaths } from './use_workspace_paths.ts';
import { WorkspacePageOutlet } from './workspace_page_outlet.tsx';
import { WorkspaceViewProvider } from './workspace_view_provider.tsx';

/**
 * Provides workspace paths and view state to the Publish page and files redirect.
 */
export function WorkspaceLayout() {
  const paths = useWorkspacePaths();
  return (
    <WorkspaceViewProvider paths={paths}>
      <WorkspacePageOutlet />
    </WorkspaceViewProvider>
  );
}
