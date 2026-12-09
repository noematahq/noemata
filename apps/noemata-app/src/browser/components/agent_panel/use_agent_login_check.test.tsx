import { describe, expect, it } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { ClientContext } from '../../client/client_provider_context.tsx';
import { useAgentLoginCheck, type AgentLoginCheck } from './use_agent_login_check.ts';

const EXPIRED: AgentLoginRequired = { message: 'Codex login expired.' };

/** Renders the hook with queued login check responses and records each reported result. */
function renderCheck(answers: (AgentLoginRequired | null)[]) {
  const providers: AgentProviderId[] = [];
  const results: (AgentLoginRequired | undefined)[] = [];
  const onResult = (login: AgentLoginRequired | undefined) => results.push(login);
  const client = {
    get: (path: string, options: { query: { provider: AgentProviderId } }) => {
      if (path !== '/internal/agent/login_status') {
        throw new Error(`unexpected client.get(${path})`);
      }
      providers.push(options.query.provider);
      return Promise.resolve({ status: 200, data: { login_required: answers.shift() ?? null } });
    },
  } as unknown as APIClient;
  const latest: { current: AgentLoginCheck | undefined } = { current: undefined };
  function Probe({ provider }: { provider: AgentProviderId }) {
    latest.current = useAgentLoginCheck(provider, onResult);
    return null;
  }
  const tree = (provider: AgentProviderId) => (
    <ClientContext.Provider value={client}>
      <Probe provider={provider} />
    </ClientContext.Provider>
  );
  const { rerender } = render(tree('codex'));
  return {
    providers,
    results,
    latest,
    setProvider: (provider: AgentProviderId) => rerender(tree(provider)),
  };
}

describe('useAgentLoginCheck', () => {
  it('checks only providers that support a login check', async () => {
    const { providers, results, latest, setProvider } = renderCheck([EXPIRED]);
    await waitFor(() => expect(results).toEqual([EXPIRED]));
    setProvider('claude_code');
    expect(latest.current?.check).toBeUndefined();
    expect(providers).toEqual(['codex']);
  });

  it('reports a passing check again as no login problem', async () => {
    const { results, latest } = renderCheck([EXPIRED, null]);
    await waitFor(() => expect(results).toEqual([EXPIRED]));
    act(() => latest.current?.check?.());
    expect(latest.current?.checking).toBe(true);
    await waitFor(() => expect(latest.current?.checking).toBe(false));
    expect(results).toEqual([EXPIRED, undefined]);
  });
});
