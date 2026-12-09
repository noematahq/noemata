import { useMemo } from 'react';
import { createNodeIdChannel } from '../../highlight/node_id_channel.tsx';

/**
 * The "reveal this inspectable in the debug panel" channel, keyed by readable
 * node id. Set from outside the panel (the inspect menu's "Debug" action) and
 * consumed by `DebugPanelView` once it is open, which selects the matching
 * inspectable and clears the request. Provider-scoped (mounted in `Chrome`) so a
 * request made before the panel mounts is still waiting when it does.
 */
const channel = createNodeIdChannel();

/** Provides the debug-navigation channel. Mount once, above the inspect menu and the panel. */
export const DebugNavigationProvider = channel.Provider;

const noop = (): void => {};

/** A stable callback to ask the debug panel to reveal an inspectable by node id. */
export function useRequestDebugTarget(): (nodeId: string) => void {
  return channel.useStore()?.set ?? noop;
}

/**
 * The panel's side of the channel: subscribe to requests, read the pending
 * target, and clear it once applied. All three are stable, so an effect can
 * depend on them without re-subscribing. Inert outside the provider.
 */
export function useDebugNavigation(): {
  subscribe: (listener: () => void) => () => void;
  read: () => string | null;
  clear: () => void;
} {
  const store = channel.useStore();
  return useMemo(
    () =>
      store
        ? { subscribe: store.subscribe, read: store.get, clear: () => store.set(null) }
        : { subscribe: () => noop, read: () => null, clear: noop },
    [store],
  );
}
