import { createContext, useContext } from 'react';
import type { PageRenderHost } from '@noemata/frames/shared/store/page_render_host.ts';

export const PageRenderHostContext = createContext<PageRenderHost | null>(null);

/**
 * Returns the session's {@link PageRenderHost}: the frame resolver of every
 * render surface, and the owner of the instance nodes they read. Call this
 * hook inside `WorkspaceProvider`.
 */
export function usePageRenderHost(): PageRenderHost {
  const host = useContext(PageRenderHostContext);
  if (!host) {
    throw new Error('usePageRenderHost must be used within WorkspaceProvider');
  }
  return host;
}
