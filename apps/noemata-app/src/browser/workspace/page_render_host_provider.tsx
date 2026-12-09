import { useState } from 'react';
import { PageRenderHost } from '@noemata/frames/shared/store/page_render_host.ts';
import { useFrameCommandRunner } from '../commands/use_frame_command_runner.ts';
import { useDBEngine } from '../db/use_db_engine.ts';
import { useDisposalAfterUnmount } from './use_disposal_after_unmount.ts';
import { PageRenderHostContext } from './use_page_render_host.ts';
import { useWorkspaceContext } from './use_workspace_context.ts';

function disposeHost(host: PageRenderHost): void {
  host[Symbol.dispose]();
}

/**
 * Provides one {@link PageRenderHost} for the workspace's frame store, the
 * tab's DB engine and the browser command runner. The frame page, the render
 * page and the notebook panel share it, so they share one route cache.
 *
 * The provider creates the host during render, so its children receive a
 * live host in every commit, the first one included, and stay mounted when
 * the store, the engine or the command runner is replaced: the render that
 * reads a new input creates the next host. A host that left the tree is
 * disposed after the commit and before the frame store
 * ({@link useDisposalAfterUnmount}). A host that a discarded render created
 * owned nothing: it resolved nothing, holds no subscription and built no
 * instance node, so it needs no disposal. Must be rendered inside
 * `WorkspaceContext`, `DBEngineProvider` and `BrowserCommandRegistryProvider`.
 */
export function PageRenderHostProvider({ children }: { children: React.ReactNode }) {
  const { frameStore } = useWorkspaceContext();
  const engine = useDBEngine();
  const commands = useFrameCommandRunner();
  const [kept, setKept] = useState(() => new PageRenderHost(frameStore, engine, commands));
  let host = kept;
  if (host.store !== frameStore || host.engine !== engine || host.commands !== commands) {
    host = new PageRenderHost(frameStore, engine, commands);
    setKept(host);
  }

  useDisposalAfterUnmount(host, disposeHost, 'node_host');

  return <PageRenderHostContext value={host}>{children}</PageRenderHostContext>;
}
