import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { changedCheckFiles } from './changed_check_files.mts';
import { execOpts, rootDir } from './check_context.mts';

const fix = process.argv.includes('--fix');

// Cache lint results under node_modules/.cache: the cache is then per-worktree
// (each worktree has its own node_modules) and already gitignored — a cache at
// the repo root would be untracked and trip the pre-push clean-tree gate. The
// content strategy keys on file content, so a `git checkout` or worktree switch
// (which rewrites mtimes) still yields correct hits instead of stale misses.
const cacheDir = path.join(rootDir, 'node_modules', '.cache', 'eslint');
mkdirSync(cacheDir, { recursive: true });
const cache = [
  '--cache',
  '--cache-location',
  path.join(cacheDir, 'eslintcache'),
  '--cache-strategy',
  'content',
];

const selection = changedCheckFiles('Linting');
const targets = 'all' in selection ? ['.'] : selection.files;

if (targets.length > 0) {
  // `--no-warn-ignored` passes over listed files that no configuration matches.
  execFileSync(
    'eslint',
    [...targets, ...(fix ? ['--fix'] : []), '--no-warn-ignored', ...cache],
    execOpts,
  );
}
