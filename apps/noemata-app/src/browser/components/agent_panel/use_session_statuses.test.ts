import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { ClientContext } from '../../client/client_provider_context.tsx';
import { useSessionStatuses } from './use_session_statuses.ts';

describe('useSessionStatuses', () => {
  it('loads statuses and aborts the request on unmount', async () => {
    let requestSignal: AbortSignal | undefined;
    const client = {
      get: async (_path: string, options: { signal: AbortSignal }) => {
        requestSignal = options.signal;
        return { status: 200, data: { statuses: { 'sess-a': 'running' } } };
      },
    } as unknown as APIClient;
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ClientContext.Provider, { value: client }, children);

    const { result, unmount } = renderHook(() => useSessionStatuses(), { wrapper });

    await waitFor(() => expect(result.current).toEqual({ 'sess-a': 'running' }));
    unmount();
    expect(requestSignal?.aborted).toBe(true);
  });
});
