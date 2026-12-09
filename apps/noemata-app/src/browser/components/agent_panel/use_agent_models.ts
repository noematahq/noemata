import { useContext, useEffect, useMemo } from 'react';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { buildModelOptions, type AgentModelOption } from './agent_models.ts';
import { AgentModelsContext } from './agent_models_context.ts';

/** Returns the default option and provider models, and loads them on mount. */
export function useAgentModels(provider: AgentProviderId): AgentModelOption[] {
  const context = useContext(AgentModelsContext);
  if (!context) {
    throw new Error('useAgentModels must be used within an AgentModelsProvider');
  }
  const { load } = context;
  const models = context.models[provider];

  useEffect(() => {
    load(provider);
  }, [load, provider]);

  return useMemo(() => buildModelOptions(models ?? { models: [] }), [models]);
}
