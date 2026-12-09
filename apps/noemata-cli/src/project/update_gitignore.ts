import fsp from 'node:fs/promises';
import path from 'node:path';
import { DEPLOYMENT_SETTINGS_PATH } from '@noemata/cwd/deployment/settings';
import { LOCAL_GITIGNORE_PATTERN } from '@noemata/cwd/file_store/local_path';
import { SHARED_SEGMENT_PATTERNS } from '@noemata/cwd/file_store/shared_path';
import { findGitRoot } from './find_git_root.ts';
import { NOEMATA_PROJECT_LOCAL_CONFIG } from './project_files.ts';

const MANAGED_BEGIN = '# >>> noemata managed (do not edit) >>>';
const MANAGED_END = '# <<< noemata managed <<<';

/**
 * Paths Noemata manages in each project's `.gitignore`:
 * - `.data/`, `.env` — local state, generated JSON Schemas, and secrets.
 * - {@link NOEMATA_PROJECT_LOCAL_CONFIG} (`noemata.local.json`) — settings for
 *   one machine, such as its installed coding agents.
 * - `config/` (recursive) — generated service configs (`server.yml`,
 *   ClickHouse/collector bases) regenerated from `noemata.json` by
 *   `writeServiceConfigs` on every `noemata compose up` / `config`. Committing them serves
 *   no purpose (they're rewritten before anything reads them) and carries stale,
 *   port-hardcoded config into git worktrees, so they stay ignored — except the
 *   per-service override stubs.
 * - {@link DEPLOYMENT_SETTINGS_PATH} (`.settings.json`) — the deployment
 *   settings the CLI writes from `noemata.json` and the loaded integrations.
 *   Drafts on disk serve it and publications record it.
 * - the two `config/` negations re-include the override stubs (`server.overrides.yml`,
 *   `config.d/zz-overrides.xml`, `overrides/zz-overrides.yml`, matched by their
 *   `overrides` token). Git can't re-include a file under a wholly-ignored
 *   directory, so the directories are re-included first.
 * - {@link LOCAL_GITIGNORE_PATTERN} (`*.local/`) — the directories of
 *   user-specific data, stored and served like any normal file but deliberately
 *   never committed (scratch notebooks, personal frames). The file
 *   store excludes the same directories from publication via `isLocalPath`;
 *   deriving both from one constant keeps git and the file store in lockstep.
 * - {@link SHARED_SEGMENT_PATTERNS} (`*.shared.*`, `*.shared`) — deployment-scoped
 *   unversioned data (collaborative notebooks, chat rooms, run journals), excluded
 *   from file-store version control the same way; mirrored here for the same
 *   lockstep. Content meant to be versioned takes a name without the marker.
 *
 * Integration frame packs are **not** listed here: a pattern matching the pack
 * directories can only ignore them by shape, which swallows the user's own files
 * in the same directory (a concrete route beside a parameterized one, an
 * overlay). The installer writes a per-pack `.gitignore` naming exactly the files
 * it owns instead — see `syncPackGitignore`.
 */
function managedEntries(): string[] {
  return [
    '.data/',
    '.env',
    NOEMATA_PROJECT_LOCAL_CONFIG,
    'config/**',
    '!config/**/',
    '!config/**/*overrides*',
    DEPLOYMENT_SETTINGS_PATH,
    LOCAL_GITIGNORE_PATTERN,
    ...SHARED_SEGMENT_PATTERNS,
  ];
}

/**
 * Ensure `<root>/.gitignore` contains the entries Noemata manages, inside a
 * clearly-marked block. Existing user entries are preserved. The block is
 * idempotent: re-running this function does not duplicate entries.
 */
export async function updateGitignore(root: string): Promise<void> {
  // Only manage a `.gitignore` when the project lives inside a git repository.
  // Outside one there is nothing to ignore for, and we shouldn't litter a
  // non-git project directory with a `.gitignore` it never asked for.
  if ((await findGitRoot(root)) === null) {
    return;
  }

  const filePath = path.join(root, '.gitignore');

  const existing = await fsp.readFile(filePath, 'utf-8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') {
      return '';
    }
    throw err;
  });

  const block = [MANAGED_BEGIN, ...managedEntries(), MANAGED_END].join('\n');

  const blockRegex = new RegExp(
    `${escapeRegExp(MANAGED_BEGIN)}[\\s\\S]*?${escapeRegExp(MANAGED_END)}`,
  );

  let next: string;
  if (blockRegex.test(existing)) {
    next = existing.replace(blockRegex, block);
  } else {
    const prefix = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`;
    next = `${prefix}${block}\n`;
  }

  if (next !== existing) {
    await fsp.writeFile(filePath, next, 'utf-8');
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
