import * as clack from '@clack/prompts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadIntegrations } from '../integrations/load_integrations.ts';
import { probeSelectableIntegrations } from '../integrations/probe_selectable.ts';
import { chooseAgentIntegrations, detectAgentIntegrations } from './agent_integrations.ts';

vi.mock(import('@clack/prompts'), async (importOriginal) => ({
  ...(await importOriginal()),
  multiselect: vi.fn(),
}));
vi.mock('../integrations/probe_selectable.ts', () => ({
  probeSelectableIntegrations: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
});

describe('demo agent integrations', () => {
  async function detected(ids: string[]) {
    vi.mocked(probeSelectableIntegrations).mockResolvedValue(
      (await loadIntegrations()).filter((integration) => ids.includes(integration.id)),
    );
    return detectAgentIntegrations('/demo', { clickhouse: { binary: {} } }, 0);
  }

  it('offers only detected coding agents and preselects them', async () => {
    const agents = await detected(['claude_code', 'codex', 'vitest', 'clickhouse']);
    vi.mocked(clack.multiselect).mockResolvedValue(['claude_code', 'codex']);

    expect(await chooseAgentIntegrations('ask', agents)).toEqual(['claude_code', 'codex']);
    expect(vi.mocked(clack.multiselect).mock.calls[0]![0]).toMatchObject({
      options: [
        { value: 'claude_code', label: 'Claude Code' },
        { value: 'codex', label: 'Codex' },
      ],
      initialValues: ['claude_code', 'codex'],
    });
  });

  it('installs only detected agents with --agents', async () => {
    expect(await chooseAgentIntegrations('all', await detected(['codex', 'vitest']))).toEqual([
      'codex',
    ]);
    expect(clack.multiselect).not.toHaveBeenCalled();
  });

  it('does not ask about agents when only Vitest is available', async () => {
    expect(await chooseAgentIntegrations('ask', await detected(['vitest']))).toEqual([]);
    expect(clack.multiselect).not.toHaveBeenCalled();
  });
});
