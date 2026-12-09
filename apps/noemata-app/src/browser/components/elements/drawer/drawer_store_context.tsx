import { createContext, useContext, useSyncExternalStore } from 'react';
import { createDepthStore, type DepthStore } from '../../util/depth_store.ts';

/**
 * Active drawer registered at a cascade slot. `setOpen` is stored so
 * that when another drawer takes the same slot, the prior occupant can
 * be closed by the caller (the store itself never invokes it). `width`
 * is the panel's resolved CSS width — slots are sized individually, so
 * the cascade lays itself out by summing them (see `drawer_layout.ts`).
 */
export interface DrawerEntry {
  id: string;
  setOpen: (open: boolean) => void;
  width: string;
}

export type DrawerStore = DepthStore<DrawerEntry>;

const FALLBACK_STORE: DrawerStore = createDepthStore<DrawerEntry>();

export const DrawerStoreContext = createContext<DrawerStore>(FALLBACK_STORE);

export function useDrawerStore(): DrawerStore {
  return useContext(DrawerStoreContext);
}

/** The open drawers, ordered from the cascade's outermost slot inwards. */
export function useDrawerEntries(): DrawerEntry[] {
  const store = useDrawerStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
