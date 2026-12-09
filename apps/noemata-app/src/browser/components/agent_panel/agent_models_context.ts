import { createContext } from 'react';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentModels } from './agent_models.ts';

export interface AgentModelsContextValue {
  /** Model data returned by the server. Empty before a request succeeds. */
  models: Partial<Record<AgentProviderId, AgentModels>>;
  /** Starts one request. Ignores calls while a request is pending or after it succeeds. */
  load(provider: AgentProviderId): void;
}

export const AgentModelsContext = createContext<AgentModelsContextValue | null>(null);
