import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { workflowCommitWindowMs, workflowsConfigSchema } from './workflows_config.ts';

it.each([
  [{}, true],
  [{ http: { allowed_hosts: [], allow_localhost: true } }, true],
  [{ http: { allowed_hosts: [], allow_localhost: 'true' } }, false],
  [{ http: { allowed_hosts: ['slack.com', 'api.github.com'] } }, true],
  [{ http: { allowed_hosts: [] } }, true],
  [{ http: {} }, false],
  [{ http: { allowed_hosts: 'slack.com' } }, false],
  [{ enabled: false }, true],
  [{ enabled: true, run_retention_days: 14 }, true],
  [{ enabled: 'true' }, false],
  [{ enabled: true, selection: 'non_local' }, true],
  [{ selection: 'shared' }, false],
  [{ commit_window: '25ms' }, true],
  [{ commit_window: 'none' }, true],
  [{ commit_window: '0ms' }, false],
  [{ commit_window: 25 }, false],
])('validates workflow enablement %j', (config, valid) => {
  expect(createValidatorFromSchema(workflowsConfigSchema).validate(config).valid).toBe(valid);
});

it('reads the commit window in milliseconds, 25 ms by default and 0 for none', () => {
  expect(
    [{}, { commit_window: '50ms' }, { commit_window: 'none' as const }].map(workflowCommitWindowMs),
  ).toEqual([25, 50, 0]);
});
