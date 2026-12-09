import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { ClientContext } from '../../client/client_provider_context.tsx';
import type { AgentModels } from './agent_models.ts';
import { AgentModelsProvider } from './agent_models_provider.tsx';
import { useAgentModels } from './use_agent_models.ts';

const SONNET: AgentModels = {
  models: [{ name: 'sonnet', label: 'Sonnet' }],
  default_model: { label: 'Opus' },
};

function Panel({ provider }: { provider: AgentProviderId }) {
  const models = useAgentModels(provider);
  return <output>{models.map((model) => model.label).join(', ')}</output>;
}

/** Provides queued model responses and lets tests open or close the panel. */
function renderPanel(answers: (AgentModels | Error)[]) {
  const calls = { count: 0, providers: [] as AgentProviderId[] };
  const client = {
    get: (path: string, options: { query: { provider: AgentProviderId } }) => {
      calls.providers.push(options.query.provider);
      if (path !== '/internal/agent/models') {
        throw new Error(`unexpected client.get(${path})`);
      }
      const answer = answers[calls.count++];
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve({ status: 200, data: answer });
    },
  } as unknown as APIClient;
  const tree = (open: boolean, provider: AgentProviderId = 'claude_code') => (
    <ClientContext.Provider value={client}>
      <AgentModelsProvider>{open ? <Panel provider={provider} /> : null}</AgentModelsProvider>
    </ClientContext.Provider>
  );
  const { rerender } = render(tree(true));
  return {
    calls,
    setOpen: (open: boolean) => rerender(tree(open)),
    setProvider: (provider: AgentProviderId) => rerender(tree(true, provider)),
  };
}

const offered = () => screen.getByRole('status').textContent;

describe('useAgentModels', () => {
  it('loads and caches each provider independently', async () => {
    const { calls, setProvider } = renderPanel([
      SONNET,
      { models: [{ name: 'codex', label: 'Codex' }] },
    ]);
    await waitFor(() => expect(offered()).toBe('Opus, Sonnet'));
    setProvider('codex');
    expect(offered()).toBe('Default');
    await waitFor(() => expect(offered()).toBe('Default, Codex'));
    setProvider('claude_code');
    expect(offered()).toBe('Opus, Sonnet');
    expect(calls.providers).toEqual(['claude_code', 'codex']);
  });

  it('shows Default while models load, then shows the default model and the server models', async () => {
    renderPanel([SONNET]);

    expect(offered()).toBe('Default');
    await waitFor(() => expect(offered()).toBe('Opus, Sonnet'));
  });

  it('reuses one request while the panel closes and reopens', async () => {
    const { calls, setOpen } = renderPanel([SONNET]);
    await waitFor(() => expect(offered()).toBe('Opus, Sonnet'));

    setOpen(false);
    setOpen(true);

    expect(offered()).toBe('Opus, Sonnet');
    expect(calls.count).toBe(1);
  });

  it('keeps Default after failure and retries when the panel reopens', async () => {
    const { calls, setOpen } = renderPanel([new Error('claude is not installed'), SONNET]);
    await waitFor(() => expect(calls.count).toBe(1));
    expect(offered()).toBe('Default');

    setOpen(false);
    setOpen(true);

    await waitFor(() => expect(offered()).toBe('Opus, Sonnet'));
  });
});
