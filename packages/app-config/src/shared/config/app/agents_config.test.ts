import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { agentsConfigSchema } from './agents_config.ts';

it.each([
  [{ codex: { approval_policy: 'untrusted', approvals_reviewer: 'auto_review' } }, true],
  [{ codex: { approval_policy: 'invalid' } }, false],
  [{ codex: { approvals_reviewer: 'invalid' } }, false],
  [
    {
      codex: {
        approval_policy: {
          granular: { sandbox_approval: true, rules: false, mcp_elicitations: false },
        },
      },
    },
    true,
  ],
  [{ codex: { approval_policy: { granular: { sandbox_approval: true } } } }, false],
  [{ pi: {} }, true],
  [{ pi: { executable_path: '/bin/pi' } }, false],
  [{ pi: { default_effort: 'high' } }, true],
  [{ pi: { default_effort: 'ultra' } }, false],
  [{ codex: {} }, true],
  [{ claude_code: { permission_mode: 'auto', default_effort: 'high' } }, true],
  [{ claude_code: { permission_mode: 'invalid' } }, false],
  [{ claude_code: { default_effort: 'ultra' } }, false],
  [{ codex: { default_effort: 'xhigh' } }, true],
  [{ codex: { default_effort: 'invalid' } }, false],
  [{ claude_code: { fast_model: 'haiku' } }, false],
  [{ codex: { fast_model: 'small' } }, false],
  [{ codex: { permission_profile: 'git-write' } }, true],
  [{ codex: { permission_profile: ':workspace' } }, true],
  [{ codex: { permission_profile: '' } }, false],
  [{ codex: { permission_profile: 1 } }, false],
  [{ codex: { permission_profile: 'git-write', sandbox_mode: 'workspace-write' } }, false],
  [{ codex: { permission_profile: 'git-write', sandbox_mode: 'danger-full-access' } }, false],
  [{ codex: { permission_profile: 'git-write', sandbox_workspace_write: {} } }, false],
  [{ claude_code: { permission_profile: 'git-write' } }, false],
  [{ codex: { sandbox_mode: 'workspace-write' } }, true],
  [
    {
      codex: {
        sandbox_workspace_write: { network_access: false, writable_roots: ['/tmp/output'] },
      },
    },
    true,
  ],
  [{ codex: { sandbox_mode: 'workspace-write', sandbox_workspace_write: {} } }, true],
  [{ codex: { sandbox_mode: 'read-only' } }, true],
  [{ codex: { sandbox_mode: 'danger-full-access' } }, true],
  [{ codex: { sandbox_mode: 'read-only', sandbox_workspace_write: {} } }, false],
  [
    {
      codex: {
        sandbox_mode: 'danger-full-access',
        sandbox_workspace_write: { network_access: false },
      },
    },
    false,
  ],
  [{ codex: { sandbox_mode: 'invalid' } }, false],
  [{ codex: { sandbox_workspace_write: { writable_roots: ['/tmp', 1] } } }, false],
  [{ codex: { sandbox_workspace_write: { network_access: 'true' } } }, false],
  [{ codex: { sandbox_workspace_write: { exclude_slash_tmp: true } } }, false],
  [{ codex: { approval_policy: 'on-request' } }, true],
  [{ claude_code: { sandbox_mode: 'workspace-write' } }, false],
  [{ claude_code: { sandbox_workspace_write: {} } }, false],
])('validates agent permissions %j', (config, valid) => {
  expect(createValidatorFromSchema(agentsConfigSchema).validate(config).valid).toBe(valid);
});
