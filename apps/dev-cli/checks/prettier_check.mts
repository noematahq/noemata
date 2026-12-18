import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { changedCheckFiles } from './changed_check_files.mts';
import { execOpts, rootDir } from './check_context.mts';
import { prettierFullRunTargets } from './prettier_targets.mts';

const fix = process.argv.includes('--fix');

// `--experimental-cli` selects Prettier's new performance-improving CLI. A cached
// run takes about 0.6s, against 5s with the current default CLI.

const cacheDir = path.join(rootDir, 'node_modules', '.cache', 'prettier');
mkdirSync(cacheDir, { recursive: true });
// `fix` is part of the cache key, so we have separate cache files to prevent
// mixing runs clearing the cache.
const cacheFile = fix ? 'experimental_cli_fix.json' : 'experimental_cli_check.json';

const selection = changedCheckFiles('Formatting');
const targets = 'all' in selection ? prettierFullRunTargets() : selection.files;
// The cache file describes a run over every file, so a run over changed files
// skips it. `--ignore-unknown` passes over listed files Prettier has no parser for.
const scope =
  'all' in selection ? ['--cache-location', path.join(cacheDir, cacheFile)] : ['--no-cache'];

if (targets.length > 0) {
  execFileSync(
    'prettier',
    [
      ...targets,
      ...scope,
      '--ignore-unknown',
      '--experimental-cli',
      fix ? '-w' : '-c',
      '--log-level',
      'warn',
    ],
    execOpts,
  );
}
