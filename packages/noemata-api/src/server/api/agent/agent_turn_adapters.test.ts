import { describe, expect, it } from 'vitest';
import { agentTurnAdapters } from './agent_turn_adapters.ts';
import type { EnabledAgentFor } from './resolve_enabled_agent.ts';

function claudeCode(
  config: EnabledAgentFor<'claude_code'>['config'],
): EnabledAgentFor<'claude_code'> {
  return { provider: 'claude_code', config, projectDir: '/project', cwd: '/project' };
}

describe('agentTurnAdapters capabilities', () => {
  it('offers the Claude Desktop hand-off when it is enabled', () => {
    const { capabilities } = agentTurnAdapters.claude_code;
    expect(capabilities(claudeCode({ open_in_desktop: true }))).toEqual(['open_in_desktop']);
    expect(capabilities(claudeCode({}))).toEqual([]);
    expect(capabilities(claudeCode({ open_in_desktop: false }))).toEqual([]);
  });

  it('offers nothing for Codex', () => {
    expect(
      agentTurnAdapters.codex.capabilities({
        provider: 'codex',
        config: {},
        projectDir: '/project',
        cwd: '/project',
      }),
    ).toEqual([]);
  });
});
