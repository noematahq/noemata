import * as clack from '@clack/prompts';
import { applyDraftUpdate, planDraftUpdate } from '@noemata/cwd/deployment/draft_update';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { checkoutDraft } from '../../checkout/checkout_draft.ts';
import { withProjectDB } from '../db/project_db.ts';
import { withProjectDeployment } from './with_project_deployment.ts';

/**
 * Updates a remote checkout after `init`. With `disk: true`, writes the served
 * revision through the draft update and preserves local edits. Without a disk
 * draft or tracked revision, records the served version as the base of each
 * file already held at that version. This records no files and prevents those
 * files from differing on first publication.
 */
export async function materializeRevision(options: {
  project: Project;
  logger: Logger;
  signal: AbortSignal;
}): Promise<void> {
  const { project, logger, signal } = options;
  const { fs } = project.config;
  if (!fs || !('remote' in fs)) {
    return;
  }
  const materialize = fs.remote.disk === true;
  await withProjectDB({ project, logger }, (db) =>
    withProjectDeployment({ db, reads: 'serving', signal }, async ({ history }) => {
      const draft = checkoutDraft(project.dir, signal);
      if (!materialize) {
        // A tracked revision means `noemata fetch` or a publication already recorded the bases.
        if ((await draft.revision(signal)) !== null) {
          return;
        }
        const { revision, adopt } = await planDraftUpdate({ draft, history, signal });
        await draft.resolve(
          adopt.map(({ path, revision: base }) => ({ ours: { path, base } })),
          revision.id,
          signal,
        );
        return;
      }
      const plan = await planDraftUpdate({ draft, history, signal });
      const report = await applyDraftUpdate({ plan, draft, history, conflicts: 'keep', signal });
      clack.log.info(
        `Materialized ${report.taken.length} file(s) from revision ${plan.revision.id}.`,
      );
      if (report.conflicts.length > 0) {
        clack.log.warn(
          `Kept ${report.conflicts.length} local conflict(s). Run \`noemata fetch\` to resolve them.`,
        );
      }
    }),
  );
}
