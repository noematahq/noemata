import { describe, expect, it } from 'vitest';
import { BadRequestError } from '@noemata/tinyschema/oats';
import type { EnabledAgent } from './resolve_enabled_agent.ts';
import { validateAgentEffort } from './agent_effort.ts';

const claude: EnabledAgent = {
  provider: 'claude_code',
  cwd: '/project',
  projectDir: '/project',
  config: {},
};

describe('validateAgentEffort', () => {
  it.each(['none', 'minimal', 'ultra'] as const)(
    'rejects %s for Claude Code and accepts it for Codex',
    (effort) => {
      expect(() => validateAgentEffort(claude, undefined, effort)).toThrow(BadRequestError);
      expect(() =>
        validateAgentEffort({ ...claude, provider: 'codex' }, undefined, effort),
      ).not.toThrow();
    },
  );

  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'accepts Claude Code effort %s',
    (effort) => {
      expect(() => validateAgentEffort(claude, undefined, effort)).not.toThrow();
    },
  );

  it('enforces the configured model subset and permits omitted effort', () => {
    const configured: EnabledAgent = {
      ...claude,
      config: { models: [{ name: 'limited', label: 'Limited', effort_levels: ['low'] }] },
    };
    expect(() => validateAgentEffort(configured, 'limited', 'high')).toThrow(
      'Model limited does not support effort high',
    );
    expect(() => validateAgentEffort(configured, 'limited', 'low')).not.toThrow();
    expect(() => validateAgentEffort(configured, 'limited', undefined)).not.toThrow();
  });
});
