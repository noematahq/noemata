import { expect, it } from 'vitest';
import { upgradeHistoryDecision } from './upgrade_history_inputs.mts';

it('runs the rehearsal for upgrade code, migrations, schema versions, and its own scripts', () => {
  const decisions = Object.fromEntries(
    [
      ['apps/noemata-cli/src/upgrade/upgrade_workspace.ts'],
      ['README.md', 'apps/noemata-cli/src/upgrade/migrations/0014_block_foreach.ts'],
      ['packages/cwd/src/shared/deployment/deployment_schema_version.json'],
      ['packages/deployment/src/schema_versions/schema_version_snapshots.ts'],
      ['apps/dev-cli/checks/upgrade_history.mts'],
      ['apps/noemata-cli/src/publish/command.ts', 'packages/integrations/core/frames/a.json'],
      [],
    ].map((changed) => [changed.join(' + '), upgradeHistoryDecision(changed)]),
  );
  expect({ ...decisions, unlisted: upgradeHistoryDecision(undefined) }).toEqual({
    'apps/noemata-cli/src/upgrade/upgrade_workspace.ts': {
      run: 'apps/noemata-cli/src/upgrade/upgrade_workspace.ts is an upgrade input',
    },
    'README.md + apps/noemata-cli/src/upgrade/migrations/0014_block_foreach.ts': {
      run: 'apps/noemata-cli/src/upgrade/migrations/0014_block_foreach.ts is an upgrade input',
    },
    'packages/cwd/src/shared/deployment/deployment_schema_version.json': {
      run: 'packages/cwd/src/shared/deployment/deployment_schema_version.json is an upgrade input',
    },
    'packages/deployment/src/schema_versions/schema_version_snapshots.ts': {
      run: 'packages/deployment/src/schema_versions/schema_version_snapshots.ts is an upgrade input',
    },
    'apps/dev-cli/checks/upgrade_history.mts': {
      run: 'apps/dev-cli/checks/upgrade_history.mts is an upgrade input',
    },
    'apps/noemata-cli/src/publish/command.ts + packages/integrations/core/frames/a.json': {
      skip: 'no upgrade input among the 2 changed files',
    },
    '': { skip: 'no upgrade input among the 0 changed files' },
    unlisted: { run: 'git could not list the changed files' },
  });
});
