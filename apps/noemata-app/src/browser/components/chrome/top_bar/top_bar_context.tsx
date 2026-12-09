import { createContext } from 'react';
import { createDepthStore, type DepthStore } from '../../util/depth_store.ts';

/** A single breadcrumb entry registered by a `TopBarScope`. */
export interface Crumb {
  label: string;
  href?: string;
}

/** Inspect-mode state registered for the top bar's Inspect button. */
export interface InspectControl {
  active: boolean;
  onToggle: () => void;
}

/** Query state registered for the top bar's Debug button. */
export interface DebugControl {
  /** Whether the page's queries are loading or refetching. */
  loading: boolean;
}

/** @internal */
export interface TopBarStores {
  crumbs: DepthStore<Crumb>;
  inspect: DepthStore<InspectControl>;
  debug: DepthStore<DebugControl>;
}

/** @internal */
export function createTopBarStores(): TopBarStores {
  return {
    crumbs: createDepthStore<Crumb>(),
    inspect: createDepthStore<InspectControl>(),
    debug: createDepthStore<DebugControl>(),
  };
}

/** @internal Holds the stores shared across all TopBar components. */
export const StoreContext = createContext<TopBarStores | null>(null);

/** @internal Tracks the nesting depth of `TopBarScope` and page-control registrars. */
export const DepthContext = createContext(0);
