import { createLazyRoute } from '@tanstack/react-router';
import { FilesRedirect } from './files_redirect.tsx';
import { WorkspaceLayout } from './workspace_layout.tsx';

export const WorkspaceLayoutRoute = createLazyRoute('/index/workspace')({
  component: WorkspaceLayout,
});

export const FilesRedirectRoute = createLazyRoute('/index/workspace/')({
  component: FilesRedirect,
});
