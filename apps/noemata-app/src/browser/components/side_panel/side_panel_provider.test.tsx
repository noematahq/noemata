import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import { SidePanelProvider, type SidePanelAvailability } from './side_panel_provider.tsx';
import type { SidePanelContextValue } from './side_panel_types.ts';
import { useSidePanelContext } from './use_side_panel_context.ts';

const ALL_AVAILABLE: SidePanelAvailability = { agent: true, notebook: true };
const AGENT_ONLY: SidePanelAvailability = { agent: true, notebook: false };

function render(availability: SidePanelAvailability) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SidePanelProvider availability={availability}>{children}</SidePanelProvider>
  );
  return renderHook(() => useSidePanelContext(), { wrapper });
}

/** The subset of open panels, as a sorted string, for compact assertions. */
function openPanels(ctx: SidePanelContextValue): string {
  return (['agent', 'debug', 'editor', 'notebook'] as const)
    .filter((id) => ctx[id].isOpen)
    .join(',');
}

beforeEach(() => {
  localStorage.clear();
  // The store caches parsed values in memory; a same-window `clear()` fires no
  // `storage` event, so drop the cache too or open state leaks between tests.
  localStorageStore.clearCache();
});

describe('SidePanelProvider', () => {
  it('starts fully closed', () => {
    const { result } = render(ALL_AVAILABLE);
    expect(result.current.visible).toBe(false);
    expect(result.current.fullscreen).toBe(false);
  });

  it('opening a panel makes the region visible', () => {
    const { result } = render(ALL_AVAILABLE);
    act(() => result.current.agent.open());
    expect(result.current.visible).toBe(true);
    expect(openPanels(result.current)).toBe('agent');
  });

  it('toggleAll hides every panel, then "show all" restores the stashed set', () => {
    const { result } = render(ALL_AVAILABLE);
    act(() => result.current.agent.open());
    act(() => result.current.editor.open());

    act(() => result.current.toggleAll());
    expect(result.current.visible).toBe(false);
    // Genuinely closed, with the set stashed for restore.
    expect(openPanels(result.current)).toBe('');

    act(() => result.current.toggleAll());
    expect(result.current.visible).toBe(true);
    expect(openPanels(result.current)).toBe('agent,editor');
  });

  it('opening a single panel from the closed state opens just that one', () => {
    const { result } = render(ALL_AVAILABLE);
    act(() => result.current.agent.open());
    act(() => result.current.editor.open());
    act(() => result.current.toggleAll());
    expect(openPanels(result.current)).toBe('');

    // Only the clicked panel opens — the stash is not restored.
    act(() => result.current.notebook.open());
    expect(openPanels(result.current)).toBe('notebook');
  });

  it('toggleAll from fully closed with no stash opens every available panel', () => {
    const { result } = render(AGENT_ONLY);
    act(() => result.current.toggleAll());
    // Agent (available) + debug and editor (always available); notebook gated out.
    expect(openPanels(result.current)).toBe('agent,debug,editor');
    expect(result.current.visible).toBe(true);
  });

  it('toggleFullscreen fills the region and exits back to the split', () => {
    const { result } = render(ALL_AVAILABLE);
    act(() => result.current.agent.open());

    act(() => result.current.toggleFullscreen());
    expect(result.current.fullscreen).toBe(true);

    act(() => result.current.toggleFullscreen());
    expect(result.current.fullscreen).toBe(false);
    expect(result.current.visible).toBe(true);
  });

  it('closing the last panel drops full screen so a later reopen is not full screen', () => {
    const { result } = render(ALL_AVAILABLE);
    act(() => result.current.agent.open());
    act(() => result.current.toggleFullscreen());
    expect(result.current.fullscreen).toBe(true);

    act(() => result.current.agent.close());
    expect(result.current.visible).toBe(false);

    act(() => result.current.agent.open());
    expect(result.current.fullscreen).toBe(false);
  });

  it('full screen stays off while more than one panel remains open on close', () => {
    const { result } = render(ALL_AVAILABLE);
    act(() => result.current.agent.open());
    act(() => result.current.debug.open());
    act(() => result.current.toggleFullscreen());

    // Closing one of two open panels keeps the region (and full screen) alive.
    act(() => result.current.agent.close());
    expect(result.current.fullscreen).toBe(true);
    expect(openPanels(result.current)).toBe('debug');
  });

  it('closeAll clears open panels, the stash, and full screen', () => {
    const { result } = render(AGENT_ONLY);
    act(() => result.current.agent.open());
    act(() => result.current.toggleAll()); // hide → stashes [agent]
    act(() => result.current.agent.open()); // reopen just agent
    act(() => result.current.toggleFullscreen());

    act(() => result.current.closeAll());
    expect(result.current.visible).toBe(false);
    expect(result.current.fullscreen).toBe(false);

    // Stash was cleared, so a reveal is a cold start (every available panel),
    // not a restore of the earlier [agent] stash.
    act(() => result.current.toggleAll());
    expect(openPanels(result.current)).toBe('agent,debug,editor');
  });
});
