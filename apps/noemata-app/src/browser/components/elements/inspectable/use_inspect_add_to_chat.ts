import { useContext } from 'react';
import { type InspectChatBlock, InspectModeContext } from './inspect_mode_context.tsx';

/**
 * Returns the page handler for adding selected blocks to the agent chat, or
 * `undefined` when the page does not provide agent chat.
 */
export function useInspectAddToChat():
  ((blocks: ReadonlyArray<InspectChatBlock | null>) => void) | undefined {
  return useContext(InspectModeContext).addToChat;
}
