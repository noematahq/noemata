import { createContext, useContext, useState, type ReactNode } from 'react';

/**
 * A single nullable node id with pub/sub — the core of a "node id channel". Held
 * in context by {@link createNodeIdChannel} and read via `useSyncExternalStore`,
 * so a change notifies only the components that select the affected id.
 */
class NodeIdStore {
  private value: string | null = null;
  private readonly listeners = new Set<() => void>();

  get = (): string | null => this.value;

  set = (next: string | null): void => {
    if (next === this.value) {
      return;
    }
    this.value = next;
    for (const listener of this.listeners) {
      listener();
    }
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export interface NodeIdChannel {
  /** Provides a fresh, stable store to the subtree. */
  Provider: (props: { children: ReactNode }) => ReactNode;
  /** The channel's store, or `null` outside its provider. */
  useStore: () => NodeIdStore | null;
}

/**
 * Create a provider-scoped node-id channel. The provider holds ONE
 * {@link NodeIdStore} for its lifetime (via a lazy `useState` initializer), so
 * the context value identity never changes and consuming the context alone
 * never re-renders — components subscribe to the slice they care about with
 * `useSyncExternalStore(store.subscribe, …)`, so only the matching node updates.
 * `useStore` returns `null` outside a provider, so consumers degrade to "no
 * channel" rather than throwing (the highlight/nav features simply go inert).
 */
export function createNodeIdChannel(): NodeIdChannel {
  const Context = createContext<NodeIdStore | null>(null);

  function Provider({ children }: { children: ReactNode }) {
    const [store] = useState(() => new NodeIdStore());
    return <Context.Provider value={store}>{children}</Context.Provider>;
  }

  return { Provider, useStore: () => useContext(Context) };
}
