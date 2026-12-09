import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { execOpts, rootDir } from './check_context.mts';

/**
 * Installs integration content from this tree into development projects under
 * `projects/`, except those in {@link SKIPPED_PROJECTS}. Validates the frames
 * written by each installation.
 *
 * The command writes gitignored frame packs, data, and skills under
 * `.agents/skills/noemata-*` and `.claude/skills/noemata-*` at the repository
 * root. This check keeps those installed copies current after source changes.
 */
const PROJECTS_DIR = 'projects';

/**
 * `dev-remote` serves the demo deployment's drafts from disk. Installing
 * source packs there would create unpublished draft edits; `pnpm demo:publish`
 * installs and publishes source packs intentionally.
 */
const SKIPPED_PROJECTS = new Set(['dev-remote']);

/**
 * Pass `--no-external-edits` so the install does not change files outside each
 * project, including the repository's `.claude/settings.json` and the
 * developer's `~/.claude/settings.json` OTLP endpoint. `pnpm all` must not
 * change either file.
 */
const REINSTALL_ARGS = ['--no-external-edits'];

// Read-only mode: the install writes, and every task in that mode is a detector.
if (process.argv.includes('--check')) {
  process.exit(0);
}

const projectsRoot = path.join(rootDir, PROJECTS_DIR);
const projects = fs.existsSync(projectsRoot)
  ? fs
      .readdirSync(projectsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => !SKIPPED_PROJECTS.has(name))
      .filter((name) => fs.existsSync(path.join(projectsRoot, name, 'noemata.json')))
      .sort()
  : [];

if (projects.length === 0) {
  process.exit(0);
}

// Sequential on purpose: every project installs the same skill pack to the same
// git root, so running them concurrently races two writers over one file.
let failed = false;
for (const name of projects) {
  const result = spawnSync(
    'node',
    [
      path.join('apps', 'noemata-cli', 'src', 'main.ts'),
      'integration',
      'reinstall',
      '--project',
      path.join(PROJECTS_DIR, name),
      ...REINSTALL_ARGS,
    ],
    execOpts,
  );
  if (result.status !== 0) {
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
