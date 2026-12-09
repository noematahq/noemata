import { useContext } from 'react';
import { CurrentFrameContext, type CurrentFrameContextValue } from './current_frame_context.ts';

export function useCurrentFrameContext(): CurrentFrameContextValue {
  const ctx = useContext(CurrentFrameContext);
  if (!ctx) {
    throw new Error('Expected CurrentFrameProvider to be defined.');
  }
  return ctx;
}

/** The frame currently rendered in the main content area, or `null`. */
export function useCurrentFrame() {
  return useCurrentFrameContext().frame;
}
