import { createContext } from 'react';

/** The frame currently rendered in the main content area. */
export interface CurrentFrame {
  frameId: string;
  /** The frame's route pattern, with a `{Name}` segment for each route parameter. */
  routeId: string;
  /** The frame's rendered title (params already substituted). */
  title: string;
}

export interface CurrentFrameContextValue {
  frame: CurrentFrame | null;
  setFrame(frame: CurrentFrame | null): void;
}

/**
 * Stores the main content frame for UI outside the frame's render tree. The
 * debug side panel reads this context to update when the route changes. Agent
 * prompts use `CurrentViewRegistry` for the current page and open notebook.
 */
export const CurrentFrameContext = createContext<CurrentFrameContextValue | null>(null);
