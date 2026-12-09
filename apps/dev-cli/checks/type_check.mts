import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { buildProjectReferences } from '@noemata/workspace/bootstrap/build_project_references.ts';
import { execOpts, logger } from './check_context.mts';

const clean = process.argv.includes('--clean');

if (clean) {
  spawnSync('find . \\( -name ".build" -o -name "*.tsbuildinfo" \\) -exec rm -rf {} +', execOpts);
}

await buildProjectReferences(logger);

// The project build runs on the TypeScript 7 compiler, installed as
// `typescript-native`. The `typescript` package stays on 6 for the tools that
// load the compiler API, which TypeScript 7 does not export.
const tscBin = path.join(
  path.dirname(createRequire(import.meta.url).resolve('typescript-native/package.json')),
  'bin',
  'tsc',
);
const result = spawnSync(
  process.execPath,
  [tscBin, '-b', 'tsconfig.build.json', ...process.argv.slice(2)],
  execOpts,
);

if (result.status === null) {
  throw result.error ?? new Error('tsc terminated without an exit code');
}

process.exit(result.status);
