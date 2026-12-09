import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Monaco from 'monaco-editor';

/** Stand-in for the Monaco namespace; only its identity matters here. */
const monaco = { editor: {} } as unknown as typeof Monaco;

/**
 * The module holds the loaded instance in module state, so each test needs a
 * fresh copy to observe the pre-load state.
 */
async function freshModule() {
  vi.resetModules();
  return import('./monaco_instance.ts');
}

describe('monaco instance store', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('reports no instance until one is published', async () => {
    const { getLoadedMonaco } = await freshModule();
    expect(getLoadedMonaco()).toBeUndefined();
  });

  it('exposes the instance once published', async () => {
    const { getLoadedMonaco, publishMonaco } = await freshModule();
    publishMonaco(monaco);
    expect(getLoadedMonaco()).toBe(monaco);
  });

  it('notifies subscribers on publish', async () => {
    const { publishMonaco, subscribeMonaco } = await freshModule();
    const listener = vi.fn();
    subscribeMonaco(listener);

    expect(listener).not.toHaveBeenCalled();
    publishMonaco(monaco);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stops notifying after unsubscribe', async () => {
    const { publishMonaco, subscribeMonaco } = await freshModule();
    const listener = vi.fn();
    subscribeMonaco(listener)();

    publishMonaco(monaco);
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps a stable snapshot across reads, so useSyncExternalStore settles', async () => {
    const { getLoadedMonaco, publishMonaco } = await freshModule();
    publishMonaco(monaco);
    expect(getLoadedMonaco()).toBe(getLoadedMonaco());
  });
});
