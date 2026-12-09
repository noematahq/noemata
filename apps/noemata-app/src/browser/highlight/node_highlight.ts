import { useSyncExternalStore } from 'react';
import { createNodeIdChannel } from './node_id_channel.tsx';

/**
 * The "highlighted node" channel — a generic way to point at a rendered engine
 * node by its readable id. Any surface can set it (the debug panel on row hover,
 * the text editor on line hover, …) and any rendered `@element/inspectable`
 * lights up when its id matches. Provider-scoped (mounted once in `Chrome`) so
 * it spans the disconnected frame-render and side-panel trees; highlight is
 * transient (one hovered thing at a time).
 */
const channel = createNodeIdChannel();

/** Provides the highlight channel. Mount once, above both the frame and the panel. */
export const NodeHighlightProvider = channel.Provider;

const noopSubscribe = (): (() => void) => () => {};
const noop = (): void => {};

/** Whether `nodeId` is the currently highlighted node. */
export function useIsNodeHighlighted(nodeId: string | undefined): boolean {
  const store = channel.useStore();
  return useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    () => store != null && nodeId !== undefined && store.get() === nodeId,
  );
}

/** A stable setter for the highlighted node (`null` clears); no-op outside the provider. */
export function useSetHighlightedNode(): (nodeId: string | null) => void {
  return channel.useStore()?.set ?? noop;
}
