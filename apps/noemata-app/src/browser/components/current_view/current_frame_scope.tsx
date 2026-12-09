import { useEffect } from 'react';
import type { CurrentFrame } from './current_frame_context.ts';
import { useCurrentFrameContext } from './use_current_frame.ts';

/**
 * Publishes the frame rendered here as the {@link useCurrentFrame} value while
 * mounted, clearing it on unmount. Render inside the frame branch of the route
 * so navigating away (or to a non-frame view) resets it to `null`.
 */
export function CurrentFrameScope({ frameId, routeId, title }: CurrentFrame) {
  const { setFrame } = useCurrentFrameContext();
  useEffect(() => {
    setFrame({ frameId, routeId, title });
    return () => setFrame(null);
  }, [setFrame, frameId, routeId, title]);
  return null;
}
