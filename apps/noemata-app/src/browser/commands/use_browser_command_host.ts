import { useMemo } from 'react';
import { assertPinnedAtHead } from '@noemata/frames/shared/commands/pinned_head.ts';
import { useClient } from '../client/use_client.ts';
import { useWorkspaceContext } from '../workspace/use_workspace_context.ts';
import type { WorkspaceContextValue } from '../workspace/workspace_types.ts';
import type { BrowserCommandHost } from './create_browser_command_registry.ts';

/**
 * Returns a browser command host over a workspace. `head` reads the ID of the
 * deployment head that `workspace` compares the pinned revision against.
 */
export function browserCommandHost(
  options: Pick<WorkspaceContextValue, 'frameStore' | 'directory' | 'revision' | 'credentials'> & {
    head: (signal: AbortSignal) => Promise<string>;
  },
): BrowserCommandHost {
  const { frameStore, directory, revision, credentials, head } = options;
  return {
    frameStore,
    revision,
    credentials,
    workspace: async (signal) => {
      await assertPinnedAtHead(revision(), () => head(signal));
      return { store: frameStore, directory };
    },
  };
}

/**
 * Returns the host for browser commands. The host exposes the workspace's
 * frame store, pinned revision, and working directory. Call this hook inside
 * `WorkspaceProvider`.
 */
export function useBrowserCommandHost(): BrowserCommandHost {
  const { frameStore, directory, revision, credentials } = useWorkspaceContext();
  const client = useClient();
  return useMemo(
    () =>
      browserCommandHost({
        frameStore,
        directory,
        revision,
        credentials,
        head: async (signal) => (await client.get('/internal/deployment/head', { signal })).data.id,
      }),
    [frameStore, directory, revision, credentials, client],
  );
}
