import path from 'node:path';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';

/**
 * On-disk locations of the `noemata-overview` skill and its docs copy, shared
 * by the generator ({@link ./generate_skill_docs.ts}) and its tests. Kept in a
 * side-effect-free module so a test can read the exact files the generator
 * writes without importing (and thereby executing) the generator script.
 */

/** The `@noemata/docs` content root whose frontmatter drives the docs hierarchy. */
export const DOCS_DIR = path.join(ROOT_DIR, 'packages', 'docs', 'content', 'docs');

/**
 * The canonical skill source — the `noemata` integration copy, carrying the
 * hand-written prose with the generated regions injected in place. The repo's
 * own installed copies under `.claude/skills/noemata-*` are gitignored and
 * owned entirely by `noemata integration reinstall` (`pnpm all`), which installs each skill from
 * its source under the integration's `skills/` directory.
 */
export const SKILL_FILE = path.join(
  ROOT_DIR,
  'packages/integrations/noemata/skills/noemata-overview/SKILL.md',
);

/**
 * Verbatim copy of the canonical skill ({@link SKILL_FILE}), placed at the
 * `@noemata/docs` content root (a sibling of `docs/`, so neither Starlight's
 * `docs/**` collection nor the docs-hierarchy glob picks it up). The `noemata`
 * frame pack ships it to `@frames/@noemata/noemata-overview.md`, where the app's
 * agent panel appends it to the system prompt as orientation.
 */
export const SKILL_DOCS_FILE = path.join(
  ROOT_DIR,
  'packages',
  'docs',
  'content',
  'noemata-overview.md',
);
