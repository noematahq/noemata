import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { useClient } from '../../client/use_client.ts';
import type { AgentModels } from './agent_models.ts';
import { AgentModelsContext, type AgentModelsContextValue } from './agent_models_context.ts';

/** Loads the model list on the first call and retains it while the panel closes and reopens.
 * Aborts a pending request when the provider unmounts.
 */
export function AgentModelsProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const [models, setModels] = useState<Partial<Record<AgentProviderId, AgentModels>>>({});
  // A failure clears the controller so a later `load` call can retry.
  const requestRef = useRef(new Map<AgentProviderId, AbortController>());

  useEffect(() => {
    const requests = requestRef.current;
    return () => {
      for (const request of requests.values()) {
        request.abort();
      }
      requests.clear();
    };
  }, []);

  const load = useCallback(
    (provider: AgentProviderId) => {
      if (requestRef.current.has(provider)) {
        return;
      }
      const controller = new AbortController();
      requestRef.current.set(provider, controller);
      client.get('/internal/agent/models', { query: { provider }, signal: controller.signal }).then(
        ({ data }) => {
          if (!controller.signal.aborted) {
            setModels((previous) => ({ ...previous, [provider]: data }));
          }
        },
        () => {
          if (requestRef.current.get(provider) === controller) {
            requestRef.current.delete(provider);
          }
        },
      );
    },
    [client],
  );

  const value = useMemo<AgentModelsContextValue>(() => ({ models, load }), [models, load]);

  return <AgentModelsContext.Provider value={value}>{children}</AgentModelsContext.Provider>;
}
