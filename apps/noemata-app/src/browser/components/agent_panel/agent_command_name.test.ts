import { describe, expect, test } from 'vitest';
import { agentCommandName } from './agent_command_name.ts';

describe('agentCommandName', () => {
  test('names the subcommand and its positional arguments', () => {
    expect(agentCommandName(['screenshot', '@noemata', '--window', '4h'])).toBe(
      'Screenshot @noemata',
    );
    expect(agentCommandName(['integration', 'reinstall', '--no-validate'])).toBe(
      'Integration reinstall',
    );
    expect(agentCommandName(['validate'])).toBe('Validate');
  });

  test('falls back to the executable when the command starts with a flag', () => {
    expect(agentCommandName(['--help'])).toBe('noemata');
    expect(agentCommandName([])).toBe('noemata');
  });
});
