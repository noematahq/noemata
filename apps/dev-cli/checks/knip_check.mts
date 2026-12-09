import { spawnSync } from 'node:child_process';
import { execOpts } from './check_context.mts';

const fix = process.argv.includes('--fix');

const result = spawnSync('knip', fix ? ['--fix'] : [], execOpts);

if (result.status === null) {
  throw result.error ?? new Error('knip terminated without an exit code');
}

process.exit(result.status);
