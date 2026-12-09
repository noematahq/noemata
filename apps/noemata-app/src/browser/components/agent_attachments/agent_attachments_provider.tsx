import { useState } from 'react';
import { AgentAttachments, AgentAttachmentsContext } from './agent_attachments.ts';

export function AgentAttachmentsProvider({ children }: { children: React.ReactNode }) {
  const [attachments] = useState(() => new AgentAttachments());
  return (
    <AgentAttachmentsContext.Provider value={attachments}>
      {children}
    </AgentAttachmentsContext.Provider>
  );
}
