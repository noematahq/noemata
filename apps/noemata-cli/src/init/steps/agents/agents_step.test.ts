import { describe, expect, it } from 'vitest';
import type { ProjectLocalConfig } from '@noemata/project-config/local/project_local_config.ts';
import { applyAgentChoices, defaultAgentChoices, runAgentsStep } from './agents_step.ts';

describe('agent setup', () => {
  it('defaults to every detected provider and preserves a recorded decline', () => {
    expect(defaultAgentChoices(undefined, ['claude_code', 'codex'])).toEqual([
      'claude_code',
      'codex',
    ]);
    expect(defaultAgentChoices(false, ['codex'])).toEqual([]);
    expect(defaultAgentChoices({ codex: {} }, ['claude_code'])).toEqual(['codex']);
  });

  it('enables the chosen providers, keeps their local settings, and records a decline', () => {
    const local = { claude_code: { cwd: '/work' } };
    expect({
      both: applyAgentChoices(local, ['claude_code', 'codex']),
      other: applyAgentChoices(local, ['codex']),
      none: applyAgentChoices(local, []),
      afterDecline: applyAgentChoices(false, ['codex']),
      firstAnswer: applyAgentChoices(undefined, ['claude_code']),
    }).toEqual({
      both: { claude_code: { cwd: '/work' }, codex: {} },
      other: { codex: {} },
      none: false,
      afterDecline: { codex: {} },
      firstAnswer: { claude_code: {} },
    });
  });

  it('returns the local config itself when no binary is installed', async () => {
    const local: ProjectLocalConfig = { agents: { claude_code: { default_effort: 'high' } } };
    expect(await runAgentsStep({ dir: '/p', config: {}, local }, async () => undefined)).toBe(
      local,
    );
  });
});
