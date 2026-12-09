import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import { SidePanel } from './side_panel.tsx';
import { SidePanelProvider } from './side_panel_provider.tsx';
import { useSidePanelContext } from './use_side_panel_context.ts';

vi.mock('../agent_panel/agent_panel.tsx', () => ({ AgentPanel: () => <div>agent panel</div> }));
vi.mock('../debug_panel/debug_panel.tsx', () => ({ DebugPanel: () => <div>debug panel</div> }));
vi.mock('../editor_panel/editor_panel.tsx', () => ({ EditorPanel: () => <div>editor panel</div> }));
vi.mock('../notebook_panel/notebook_panel.tsx', () => ({
  NotebookPanel: () => <div>notebook panel</div>,
}));

/**
 * The splitter sizes its panels from the root's measured width and syncs when a
 * `ResizeObserver` reports a change. These tests make every element measure
 * `regionWidth` and have `resizeRegion` notify each observer after changing that
 * width. The splitter syncs in a microtask, so each step awaits `act`. The
 * splitter library keeps one observer for the worker's lifetime, so `observers`
 * is not cleared between tests.
 */
let regionWidth = 0;
const observers = new Set<FakeResizeObserver>();

class FakeResizeObserver {
  readonly targets = new Set<Element>();
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    observers.add(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }

  unobserve(target: Element) {
    this.targets.delete(target);
  }

  disconnect() {}

  notify() {
    const entries = [...this.targets].map((target) => ({ target }) as ResizeObserverEntry);
    if (entries.length > 0) {
      this.callback(entries, this);
    }
  }
}

async function resizeRegion(width: number) {
  await act(async () => {
    regionWidth = width;
    observers.forEach((observer) => observer.notify());
  });
}

/** Returns each splitter panel's share in percent, keyed by panel ID. */
function panelShares(): Record<string, number> {
  const panels = document.querySelectorAll<HTMLElement>(
    '[data-scope="splitter"][data-part="panel"]',
  );
  return Object.fromEntries(
    [...panels].map((panel) => [panel.dataset.id, Number.parseFloat(panel.style.flexGrow)]),
  );
}

function renderSidePanel() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ChakraProvider value={system}>
      <SidePanelProvider availability={{ agent: true, notebook: true }}>
        {children}
        <SidePanel />
      </SidePanelProvider>
    </ChakraProvider>
  );
  return renderHook(() => useSidePanelContext(), { wrapper });
}

beforeEach(() => {
  localStorage.clear();
  localStorageStore.clearCache();
  regionWidth = 0;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, regionWidth, 600),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SidePanel', () => {
  it('fills the region when a panel opens after mounting with every panel closed', async () => {
    // `Chrome` lays the closed side region out at its 240px minimum for one
    // pass on load before collapsing it to zero. A splitter mounted during that
    // pass records the 240px width, so these steps only affect a `SidePanel`
    // that mounts its splitters while every panel is closed.
    regionWidth = 240;
    const { result } = renderSidePanel();
    await act(async () => {});
    await resizeRegion(0);

    await act(async () => result.current.editor.open());
    await resizeRegion(300);

    expect(await screen.findByText('editor panel')).toBeTruthy();
    expect(panelShares()).toMatchObject({ top: 0, bottom: 100, editor: 100, debug: 0 });
  });

  it('splits a row evenly when both panels are open', async () => {
    regionWidth = 300;
    const { result } = renderSidePanel();

    await act(async () => {
      result.current.editor.open();
      result.current.debug.open();
    });

    expect(await screen.findByText('debug panel')).toBeTruthy();
    expect(panelShares()).toMatchObject({ bottom: 100, editor: 50, debug: 50 });
  });
});
