import { useContext } from 'react';
import { InspectModeContext } from './inspect_mode_context.tsx';

/**
 * The handler that receives the inspected block's pending PNG capture, or
 * `undefined` when no image destination is present (Storybook, headless).
 * Supplied by the page via {@link InspectModeProvider}.
 */
export function useInspectCopyScreenshot(): ((image: Promise<Blob>) => void) | undefined {
  return useContext(InspectModeContext).copyScreenshot;
}
