import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { ClientContext } from '../client/client_provider_context.tsx';
import { DBEngineReactContext } from '../db/use_db_engine.ts';
import { LoggerContext } from '../logger/logger_provider_context.tsx';
import { BrowserCommandRegistryProvider } from '../commands/browser_command_registry_provider.tsx';
import { WorkspaceContext } from '../workspace/workspace_context.ts';
import type { WorkspaceContextValue } from '../workspace/workspace_types.ts';
import { DraftStatusProvider } from './draft_status_provider.tsx';
import { useDraftStatus } from './use_draft_status.ts';

/** Returns a deployment status response with the requested number of changed paths. */
function statusOf(changes: number) {
  return {
    status: 200,
    data: {
      revision: { id: 'r1', generation: 1 },
      changes: Array.from({ length: changes }, (_, index) => ({
        path: `${index}`,
        draft: 'h1',
        revision: 'h0',
        kind: 'modified',
      })),
      conflicts: [],
      local: [],
      required_version_bump: null,
    },
  };
}

describe('DraftStatusProvider', () => {
  it('reads the status again on a change and on reload, and cleans up on unmount', async () => {
    const responses = [statusOf(2), statusOf(3), statusOf(3)];
    const signals: AbortSignal[] = [];
    const client = {
      get: async (_path: string, options: { signal: AbortSignal }) => {
        signals.push(options.signal);
        return responses[Math.min(signals.length, responses.length) - 1];
      },
    } as unknown as APIClient;
    const listeners = new Set<() => void>();
    const workspace = {
      workingDirectory: {
        subscribe: (_scope: {}, listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    } as unknown as WorkspaceContextValue;
    const engine = createMockDBEngine();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ClientContext.Provider value={client}>
        <LoggerContext value={SILENT_LOGGER}>
          <DBEngineReactContext value={engine}>
            <BrowserCommandRegistryProvider>
              <WorkspaceContext.Provider value={workspace}>
                <DraftStatusProvider enabled>{children}</DraftStatusProvider>
              </WorkspaceContext.Provider>
            </BrowserCommandRegistryProvider>
          </DBEngineReactContext>
        </LoggerContext>
      </ClientContext.Provider>
    );

    const { result, unmount } = renderHook(() => useDraftStatus(), { wrapper });
    expect(result.current.status).toBeNull();
    await waitFor(() => expect(result.current.status?.changes.length).toBe(2));

    act(() => listeners.forEach((listener) => listener()));
    await waitFor(() => expect(result.current.status?.changes.length).toBe(3));

    // An unchanged response keeps the status object, which `reload` resolves with.
    const held = result.current.status;
    let reloaded = null;
    await act(async () => {
      reloaded = await result.current.reload();
    });
    expect({ sameObject: reloaded === held, stillHeld: result.current.status === held }).toEqual({
      sameObject: true,
      stillHeld: true,
    });

    unmount();
    expect({ aborted: signals.map((signal) => signal.aborted), listeners: listeners.size }).toEqual(
      {
        aborted: [true, true, true],
        listeners: 0,
      },
    );
  });
});
