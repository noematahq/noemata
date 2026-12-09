import type { CommandContext } from '@noemata/commands/command.ts';
import { readDraftStatus } from '@noemata/deployment/publication/draft_status.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { StatusOptions } from '@noemata/specs/commands/publication.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { fetchHint } from '../checkout/fetch_hint.ts';
import { formatConflicts } from '../checkout/format_conflicts.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { describeChange, describeLocalFiles } from './describe_change.ts';

/**
 * Runs `status` on the checkout of `project`. Logs each changed file, any
 * conflicts, local files excluded from publication, paths the checkout would
 * take from the latest revision, and any required version bump.
 */
export async function draftStatusOfCheckout(
  project: Project,
  logger: Logger,
  context: Pick<CommandContext<StatusOptions>, 'io' | 'signal'>,
): Promise<DraftStatusResponse> {
  const { io, signal } = context;
  const status = await withProjectDB({ project, logger }, (db) =>
    withProjectDeployment({ db, reads: 'publishing', signal }, (deployment) =>
      readDraftStatus({
        draft: checkoutDraft(project.dir, signal),
        history: deployment.history,
        signal,
      }),
    ),
  );
  for (const change of status.changes) {
    io.log('info', `${describeChange(change)} ${change.path}`);
  }
  if (status.conflicts.length > 0) {
    io.log('warn', formatConflicts(status.conflicts));
  }
  if (status.local.length > 0) {
    io.log('info', `${describeLocalFiles(status.local.length)}.`);
  }
  if (status.behind.length > 0) {
    io.log(
      'info',
      `The deployment changed ${status.behind.length} path(s) since this checkout last fetched or published them.${fetchHint(project)}`,
    );
  }
  if (status.required_version_bump !== null) {
    const { summary, detail } = status.required_version_bump;
    io.log('warn', `${summary}. ${detail}`);
  }
  return status;
}
