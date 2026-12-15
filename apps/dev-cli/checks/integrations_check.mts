import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { execOpts, rootDir } from './check_context.mts';

/**
 * Installs integration content from this tree into development projects under
 * `projects/`, except those in {@link SKIPPED_PROJECTS}. The CLI validates
 * frames written by each installation. This check also validates files that
 * Git tracks under each project's `@frames/` directory.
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

/** Returns the existing, Git-tracked file paths under a project's `@frames/` directory. */
function trackedFrameFiles(projectDir: string): string[] {
  const cwd = path.join(rootDir, projectDir);
  const result = spawnSync('git', ['ls-files', '-z', '--', '@frames'], { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Cannot list the tracked frame files of ${projectDir}: ${result.stderr}`, {
      cause: result.error,
    });
  }
  return result.stdout
    .split('\0')
    .filter((file) => file !== '' && fs.existsSync(path.join(cwd, file)));
}

/** Runs the CLI from source and returns whether it exited successfully. */
function runCLI(args: string[]): boolean {
  const main = path.join('apps', 'noemata-cli', 'src', 'main.ts');
  return spawnSync('node', [main, ...args], execOpts).status === 0;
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
  const projectDir = path.join(PROJECTS_DIR, name);
  if (!runCLI(['integration', 'reinstall', '--project', projectDir, ...REINSTALL_ARGS])) {
    failed = true;
    continue;
  }
  const files = trackedFrameFiles(projectDir);
  if (files.length === 0) {
    continue;
  }
  const fileArgs = files.flatMap((file) => ['--files', file]);
  if (!runCLI(['validate', '--project', projectDir, ...fileArgs])) {
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
