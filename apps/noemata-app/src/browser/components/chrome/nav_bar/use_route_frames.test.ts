// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRouteFrames } from './use_route_frames.ts';

const { instances } = vi.hoisted(() => ({
  instances:
    vi.fn<
      (
        id: string,
        options: { sourceId: string; scopeId: string; signal: AbortSignal },
      ) => Promise<Record<string, string>[]>
    >(),
}));
vi.mock('../../../workspace/use_workspace_context.ts', () => ({
  useWorkspaceContext: () => ({ frameCatalog: { instances } }),
}));
const node = {
  id: 'services/{Service}/+/detections/{Workflow}',
  sourceId: '+/detections/{Workflow}',
};
beforeEach(() => {
  instances.mockReset();
  instances.mockResolvedValue([{ Workflow: 'errors' }]);
});

describe('useRouteFrames', () => {
  it('queries only when expanded and reuses a settled result after reopening', async () => {
    const { result, rerender } = renderHook(
      ({ enabled }) => useRouteFrames(node, { Service: 'checkout', Workflow: 'selected' }, enabled),
      { initialProps: { enabled: false } },
    );
    expect(instances).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.instances).toEqual([{ Workflow: 'errors' }]));
    expect(
      instances.mock.calls.map(([id, { sourceId, scopeId }]) => ({ id, sourceId, scopeId })),
    ).toEqual([
      {
        id: node.id,
        sourceId: node.sourceId,
        scopeId: 'services/checkout/+/detections/%7BWorkflow%7D',
      },
    ]);
    rerender({ enabled: false });
    rerender({ enabled: true });
    expect(instances).toHaveBeenCalledTimes(1);
  });

  it('aborts a superseded host lookup and refetches under the new parent', async () => {
    instances.mockImplementation(() => new Promise(() => {}));
    const { rerender, unmount } = renderHook(
      ({ service, enabled }) => useRouteFrames(node, { Service: service }, enabled),
      { initialProps: { service: 'checkout', enabled: true } },
    );
    const first = instances.mock.calls[0]![1];
    rerender({ service: 'GET /api+', enabled: true });
    expect(first.signal.aborted).toBe(true);
    const second = instances.mock.calls[1]![1];
    expect(second.scopeId).toBe('services/GET%20%2Fapi%2B/+/detections/%7BWorkflow%7D');
    rerender({ service: 'GET /api+', enabled: false });
    expect(second.signal.aborted).toBe(true);
    expect(instances).toHaveBeenCalledTimes(2);
    unmount();
  });
});
