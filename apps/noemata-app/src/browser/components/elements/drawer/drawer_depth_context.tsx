import { createContext } from 'react';

/**
 * Structural cascade depth for nested drawers. Each `@element/drawer`
 * provides `depth + 1` to its body subtree so position is derived from
 * the React tree, not from open order — re-opening keeps the same slot.
 */
export const DrawerDepthContext = createContext<number>(0);
