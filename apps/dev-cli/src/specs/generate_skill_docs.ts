import path from 'node:path';
import fs from 'node:fs/promises';
import { format, resolveConfig } from 'prettier';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import { run } from '@noemata/app-bootstrap/run.ts';
import { DEV_CLI_TELEMETRY } from '../dev_cli_telemetry.ts';
import {
  injectHierarchy,
  parseFrontmatter,
  renderHierarchy,
  type DocPage,
} from './skill_docs_hierarchy.ts';
import {
  collectAuthoringTypes,
  injectAuthoringTypes,
  renderAuthoringTypes,
} from './skill_authoring_types.ts';
import { DOCS_DIR, SKILL_DOCS_FILE, SKILL_FILE } from './skill_files.ts';

/**
 * Regenerates the `noemata-overview` skill's two generated regions: the docs
 * information hierarchy (file, title, description — every authoring guide that
 * ships in the workspace and what each covers, derived from the `@noemata/docs`
 * markdown frontmatter) and the block/expression type vocabulary (the registered
 * `@block/*` / `@expr/*` list, derived from the frames registry). Both are read
 * from a source of truth rather than hand-maintained, so they can never drift
 * from the actual pages or registered types; `--check` verifies the committed
 * skills are up to date.
 *
 * Two committed copies are kept in sync: the canonical integration source
 * (shipped by the `noemata` integration as a skill) carries the hand-written
 * prose with the hierarchy injected in place, and a verbatim copy under
 * `@noemata/docs` (`SKILL_DOCS_FILE`) rides the `noemata` frame pack to
 * `@frames/@noemata/noemata-overview.md`, where the app's agent panel loads it
 * as system-prompt orientation. The repo's own installed copy under
 * `.agents/skills/` and host-specific destinations such as `.claude/skills/`
 * are gitignored and owned by `noemata integration reinstall`, which installs them from the canonical
 * source. The file locations live in {@link ./skill_files.ts}.
 */

async function collectPages(): Promise<DocPage[]> {
  const entries = await fs.readdir(DOCS_DIR, { recursive: true, encoding: 'utf8' });
  const files = entries.filter((entry) => entry.endsWith('.md')).sort();
  return Promise.all(
    files.map(async (file): Promise<DocPage> => {
      const source = await fs.readFile(path.join(DOCS_DIR, file), 'utf8');
      const { title, description } = parseFrontmatter(source);
      return {
        file: file.split(path.sep).join('/'),
        title: title ?? file,
        description: description ?? '',
      };
    }),
  );
}

void run(
  async ({ args, logger }) => {
    const pages = await collectPages();
    const hierarchy = renderHierarchy(pages);
    const typeVocabulary = renderAuthoringTypes(collectAuthoringTypes());

    const relPath = path.relative(ROOT_DIR, SKILL_FILE);
    const docsRelPath = path.relative(ROOT_DIR, SKILL_DOCS_FILE);
    const [current, prettierConfig, docsPrettierConfig, docsCurrent] = await Promise.all([
      fs.readFile(SKILL_FILE, 'utf8').catch(() => null),
      resolveConfig(SKILL_FILE),
      resolveConfig(SKILL_DOCS_FILE),
      fs.readFile(SKILL_DOCS_FILE, 'utf8').catch(() => null),
    ]);
    if (current === null) {
      logger.error(`Skill file is missing: ${relPath}`);
      throw new GracefulExitError(1);
    }
    const injected = injectAuthoringTypes(injectHierarchy(current, hierarchy), typeVocabulary);
    const formatted = await format(injected, { ...prettierConfig, filepath: SKILL_FILE });

    // The docs copy is a verbatim copy of the canonical integration skill,
    // re-run through Prettier under its own path so it matches the repo-wide
    // formatting check at that location.
    const docsFormatted = await format(formatted, {
      ...docsPrettierConfig,
      filepath: SKILL_DOCS_FILE,
    });

    if (args.values.check) {
      const stale = current !== formatted;
      if (stale) {
        logger.error(`Skill docs hierarchy drift detected in ${relPath}.`);
      }
      const docsStale = docsCurrent !== docsFormatted;
      if (docsStale) {
        logger.error(`Skill docs hierarchy drift detected in ${docsRelPath}.`);
      }
      if (stale || docsStale) {
        logger.error('Run `pnpm gen:skill-docs` and commit the result.');
        throw new GracefulExitError(1);
      }
      logger.info(`Skill docs hierarchy up to date: ${relPath}`);
      logger.info(`Skill docs hierarchy up to date: ${docsRelPath}`);
      return;
    }

    await Promise.all([
      writeFileIfChanged(SKILL_FILE, formatted).then((changed) => {
        logger.info(
          changed
            ? `Wrote skill docs hierarchy: ${relPath}`
            : `Skill docs hierarchy up to date: ${relPath}`,
        );
      }),
      writeFileIfChanged(SKILL_DOCS_FILE, docsFormatted).then((changed) => {
        logger.info(
          changed
            ? `Wrote skill docs hierarchy: ${docsRelPath}`
            : `Skill docs hierarchy up to date: ${docsRelPath}`,
        );
      }),
    ]);
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    description: 'Generate the docs information hierarchy into the noemata-overview skill.',
    options: {
      check: {
        type: 'boolean',
        default: false,
        description:
          'Verify the committed skills match generated output (drift detection); do not write.',
      },
    },
  },
);
