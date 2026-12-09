import { describe, expect, it } from 'vitest';
import { agentTurnEnvironment } from './agent_turn_environment.ts';

describe('agentTurnEnvironment', () => {
  it('keeps the project directory and non-Noemata variables, and sets the session ID', () => {
    expect(
      agentTurnEnvironment(
        {
          PATH: '/usr/bin',
          HOME: '/home/user',
          NODE_OPTIONS: '--import ./hooks.ts',
          NODE_ENV: 'development',
          NOEMATA_PROJECT_DIR: '/projects/demo',
          NOEMATA_WORKTREE_OFFSET: '7',
          NOEMATA_ENCRYPTION_SERVER_KEY: 'key',
          NOEMATA_INSTANCE_IDENTITY_USERNAME: 'default',
          NOEMATA_INSTANCE_IDENTITY_PASSWORD: '',
          NOEMATA_API_SECURITY_PRINCIPAL: '{}',
          NOEMATA_MANAGED: '1',
          NOEMATA_MANAGED_PROJECT: '/projects/demo',
          NOEMATA_AGENT_SESSION_ID: 'outer-session',
        },
        'session-1',
      ),
    ).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/user',
      NOEMATA_PROJECT_DIR: '/projects/demo',
      NOEMATA_AGENT_SESSION_ID: 'session-1',
    });
  });
});
