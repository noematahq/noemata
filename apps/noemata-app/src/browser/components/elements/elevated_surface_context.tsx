import { createContext } from 'react';

/**
 * Whether the subtree already sits on an elevated surface — a drawer body, a
 * notebook cell's result region, or another panel's content.
 *
 * A panel raises its own surface, so it provides `true` to everything it
 * renders and reads the ambient value to decide its own chrome: elevated
 * already, and it drops the background and border rather than stacking a card
 * on a card. Signalling elevation (rather than testing for a specific
 * container) is what makes nested panels work — a panel two levels down inside
 * a drawer looks the same as one directly inside it.
 */
export const ElevatedSurfaceContext = createContext<boolean>(false);
