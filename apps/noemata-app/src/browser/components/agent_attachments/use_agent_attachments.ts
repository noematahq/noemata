import { useContext } from 'react';
import { type AgentAttachments, AgentAttachmentsContext } from './agent_attachments.ts';

/** Returns the attachments shared by the pages and the agent panel. */
export function useAgentAttachments(): AgentAttachments {
  const attachments = useContext(AgentAttachmentsContext);
  if (!attachments) {
    throw new Error('Expected AgentAttachmentsProvider to be defined.');
  }
  return attachments;
}
