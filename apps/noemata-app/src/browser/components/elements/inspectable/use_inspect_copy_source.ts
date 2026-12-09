import { useContext } from 'react';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import { InspectModeContext } from './inspect_mode_context.tsx';

/**
 * Returns the page handler for copying selected blocks' standalone source, or
 * `undefined` when the page does not provide that action.
 */
export function useInspectCopySource():
  ((captured: ReadonlyArray<CapturedStandaloneBlock | null>) => void) | undefined {
  return useContext(InspectModeContext).copySource;
}
