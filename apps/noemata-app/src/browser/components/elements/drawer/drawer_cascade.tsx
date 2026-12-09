import { useMemo } from 'react';
import { createDepthStore } from '../../util/depth_store.ts';
import { DrawerStoreContext, type DrawerEntry } from './drawer_store_context.tsx';

interface DrawerCascadeProps {
  children: React.ReactNode;
}

/**
 * Provides the slot-keyed store used by drawers to coordinate cascade
 * ordering and sibling replacement. The cascade DOM (container with
 * shadow + slide animation) is owned by the depth-0 drawer when open,
 * not by this component — so there's nothing in the DOM when no drawer
 * is open.
 */
export function DrawerCascade({ children }: DrawerCascadeProps) {
  const store = useMemo(() => createDepthStore<DrawerEntry>(), []);
  return <DrawerStoreContext.Provider value={store}>{children}</DrawerStoreContext.Provider>;
}
