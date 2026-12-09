import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import { agentProvider, type AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { useClient } from '../../client/use_client.ts';

export interface AgentLoginCheck {
  /** Checks the login again. Undefined when the provider has no login check. */
  check: (() => void) | undefined;
  /** `true` while a check started by {@link check} runs. */
  checking: boolean;
}

/**
 * Checks the agent's login on mount and when `provider` changes, for providers
 * that support a check without a model request, and passes each result to
 * `onResult`. A failed request reports nothing; the next turn reports its error.
 */
export function useAgentLoginCheck(
  provider: AgentProviderId,
  onResult: (login: AgentLoginRequired | undefined) => void,
): AgentLoginCheck {
  const client = useClient();
  const [checking, setChecking] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const { checks_login: checksLogin } = agentProvider(provider);

  const request = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    return client
      .get('/internal/agent/login_status', { query: { provider }, signal: controller.signal })
      .then(({ data }) => onResult(data.login_required ?? undefined));
  }, [client, provider, onResult]);

  useEffect(() => {
    if (checksLogin) {
      request().catch(() => {});
    }
    return () => controllerRef.current?.abort();
  }, [request, checksLogin]);

  const check = useCallback(() => {
    setChecking(true);
    request()
      .catch(() => {})
      .finally(() => setChecking(false));
  }, [request]);

  return { check: checksLogin ? check : undefined, checking };
}
