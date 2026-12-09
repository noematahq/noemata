import { spawnSync } from 'node:child_process';
import { createProjectGraphAsync } from '@nx/devkit';
import { execOpts } from './check_context.mts';

// Graph construction validates the registry through the workspace-inputs plugin.
await createProjectGraphAsync();
const result = spawnSync(
  'knip',
  ['--strict', '--include', 'unlisted,binaries,unresolved', '--no-progress'],
  execOpts,
);
if (result.status === null) {
  throw result.error ?? new Error('Knip terminated without an exit code.');
}
process.exitCode = result.status;
