import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { useBrowserCommandHost } from '../commands/use_browser_command_host.ts';
import { useBrowserCommandRegistry } from '../commands/use_browser_command_registry.ts';
import { useWorkspaceContext } from '../workspace/use_workspace_context.ts';
import { DraftStatusContext, type DraftStatusContextValue } from './draft_status_context.ts';

type Reload = DraftStatusContextValue['reload'];

/**
 * Runs `status` on mount, after each working-directory change, and when
 * `reload` is called. If a read is requested during another read, the provider
 * starts it when the current read finishes. A failed request leaves the
 * previous status unchanged.
 *
 * Must be rendered inside `BrowserCommandRegistryProvider` and
 * `WorkspaceProvider`.
 */
export function DraftStatusProvider({
  enabled,
  children,
}: {
  /** Whether the workspace has a draft to publish. The status remains `null` otherwise. */
  enabled: boolean;
  children: ReactNode;
}) {
  const registry = useBrowserCommandRegistry();
  // The status command does not read the host, so a new host starts no read.
  const host = useBrowserCommandHost();
  const hostRef = useRef(host);
  useEffect(() => {
    hostRef.current = host;
  }, [host]);
  const { workingDirectory } = useWorkspaceContext();
  const [status, setStatus] = useState<DraftStatusResponse | null>(null);
  const reloadRef = useRef<Reload>(() => Promise.resolve(null));

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    // The provider shows the result, so the command's output is dropped.
    const io = createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, signal);
    let latest: DraftStatusResponse | null = null;
    let serialized = '';
    let running: Promise<DraftStatusResponse | null> | null = null;
    let requestedWhileRunning = false;
    const run = async () => {
      do {
        requestedWhileRunning = false;
        try {
          const data = await registry.run(
            'status',
            'json',
            {},
            { io, signal, host: hostRef.current, emit: () => {} },
          );
          const next = JSON.stringify(data);
          if (next !== serialized) {
            serialized = next;
            latest = data;
            setStatus(data);
          }
        } catch {
          // Preserve the current status; a later reload can try again.
        }
      } while (requestedWhileRunning && !signal.aborted);
      running = null;
      return latest;
    };
    const load: Reload = () => {
      if (running !== null) {
        requestedWhileRunning = true;
        return running;
      }
      running = run();
      return running;
    };
    reloadRef.current = load;
    void load();
    const unsubscribe = workingDirectory.subscribe({}, () => void load());
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [enabled, registry, workingDirectory]);

  const reload = useCallback<Reload>(() => reloadRef.current(), []);
  const value = useMemo(() => ({ status, reload }), [status, reload]);
  return <DraftStatusContext value={value}>{children}</DraftStatusContext>;
}
