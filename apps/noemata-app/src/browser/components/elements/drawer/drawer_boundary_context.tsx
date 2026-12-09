import { createContext, type RefObject } from 'react';

/**
 * Optional container the root drawer cascade anchors to. When a provider
 * supplies a (positioned, non-scrolling) element, the cascade portals into it
 * and positions itself absolutely within it; with no provider it falls back to
 * a viewport-fixed cascade portalled to `document.body`. Scoping the provider
 * by tree position is what lets a drawer opened inside the frame detail page
 * anchor there, while one opened from the notebook panel (a sibling subtree)
 * anchors to the whole document.
 */
export const DrawerBoundaryContext = createContext<RefObject<HTMLElement | null> | null>(null);
