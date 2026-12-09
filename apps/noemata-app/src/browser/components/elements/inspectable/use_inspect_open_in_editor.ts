import { useContext } from 'react';
import type { NodeSourceLocation } from '@noemata/frames/shared/blocks/runtime/node_source_location.ts';
import { InspectModeContext } from './inspect_mode_context.tsx';

/**
 * The handler that opens the inspected block's source file in the editor (at its
 * `{ path, line }` when known), or `undefined` when no editor host is present
 * (Storybook, headless). Supplied by the page via {@link InspectModeProvider}.
 */
export function useInspectOpenInEditor(): ((location?: NodeSourceLocation) => void) | undefined {
  return useContext(InspectModeContext).openInEditor;
}
