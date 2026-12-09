// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { useRouteRevision } from './use_route_revision.ts';

function definition(table: string): string {
  return JSON.stringify({
    view: { tables: { [table]: { table: {} } } },
  });
}

async function makeFrameStore(initial: Record<string, string>) {
  const files = await createFrameFixture(initial);
  return { store: files.store(), files };
}

describe('useRouteRevision', () => {
  it('starts at 0 and bumps when the watched view changes', async () => {
    const path = '@frames/root.frame.json';
    const { store, files } = await makeFrameStore({ [path]: definition('requests') });
    const { result } = renderHook(() => useRouteRevision(store, 'root'));

    expect(result.current).toBe(0);

    // Resolve once so the view's dependencies are recorded, then change one.
    await store.getRouteInvocation('root');
    await act(async () => {
      await files.write(path, definition('logs'));
    });

    expect(result.current).toBe(1);
  });

  it('ignores changes to frames the watched view does not depend on', async () => {
    const other = '@frames/other.frame.json';
    const { store, files } = await makeFrameStore({
      '@frames/root.frame.json': definition('requests'),
      [other]: definition('spans'),
    });
    const { result } = renderHook(() => useRouteRevision(store, 'root'));

    await store.getRouteInvocation('root');
    await act(async () => {
      await files.write(other, definition('spans_v2'));
    });

    expect(result.current).toBe(0);
  });
});
