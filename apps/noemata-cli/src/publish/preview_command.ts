import type { CommandContext } from '@noemata/commands/command.ts';
import { previewDeployment } from '@noemata/deployment/publication/preview_deployment.ts';
import { previewResponse } from '@noemata/deployment/publication/publication_response.ts';
import { serializeTablesPlan } from '@noemata/deployment/publication/serialize_resource_plan.ts';
import { OBJECT_KINDS, OBJECT_LABELS } from '@noemata/frames/shared/catalog/object_keys.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type {
  PreviewOptions,
  PreviewResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { listFilter } from '@noemata/frames/shared/commands/list_commands.ts';
import { deriveDeploymentName } from '../project/deployment/deployment_name.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { withProjectResources } from '../resource/with_project_resources.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import { getCliVersion } from '../version.ts';

/**
 * Previews the publication of the checkout's draft of `project` over the
 * served revision: compares the objects of the selected files, validates
 * them unless `args.validate` is `false`, and compares the `table` entries
 * with the database catalog as the current user. Writes nothing.
 */
export async function previewOnCheckout(
  project: Project,
  logger: Logger,
  args: PreviewOptions,
  signal: AbortSignal,
): Promise<PreviewResponse> {
  return withProjectDB({ project, logger }, (db) =>
    withProjectDeployment({ db, reads: 'publishing', signal }, async (deployment) =>
      previewResponse(
        await previewDeployment({
          draft: checkoutDraft(project.dir, signal),
          history: deployment.history,
          author: { name: deployment.username, username: deployment.username },
          noemataVersion: getCliVersion(),
          resourceChecks: resourceChecksOf(
            clickhouseSQLDriver,
            deriveDeploymentName(project.config, project.worktreeName),
          ),
          credentials: projectCredentialClient(db),
          selection: {
            changed: args.changed === true,
            filter: listFilter(args),
            kinds: args.kinds ?? OBJECT_KINDS,
          },
          validate: args.validate !== false,
          tables: (declarations, held) =>
            withProjectResources(
              { db, areaLayers: deployment.areaLayers, onProgress: noProgress, signal: held },
              async (installer) =>
                serializeTablesPlan(await installer.planTables(declarations, held)),
            ),
          signal,
        }),
      ),
    ),
  );
}

/** A preview runs no resource step. */
function noProgress(): void {}

/**
 * Runs `publish preview` on the checkout of `project`. Logs changed objects,
 * unresolved files, and validation findings.
 */
export async function previewPublication(
  project: Project,
  logger: Logger,
  context: Pick<CommandContext<PreviewOptions>, 'args' | 'io' | 'signal'>,
): Promise<PreviewResponse> {
  const response = await previewOnCheckout(project, logger, context.args, context.signal);
  const { io } = context;
  for (const kind of OBJECT_KINDS) {
    for (const change of response.objects[kind]) {
      io.log('info', `${change.kind.padEnd(8)} ${OBJECT_LABELS[kind].padEnd(9)} ${change.ref}`);
    }
  }
  for (const file of response.unresolved) {
    io.log('warn', `${file.path} (${file.revision} revision): ${file.message}`);
  }
  for (const issue of response.issues ?? []) {
    io.log(issue.severity === 'error' ? 'error' : 'warn', `${issue.path}: ${issue.message}`);
  }
  const tables = response.tables;
  if (tables !== null) {
    for (const refusal of tables.refusals) {
      io.log('error', `${refusal.table} (${refusal.resource}): ${refusal.reason}`);
    }
    for (const notice of tables.notices) {
      io.log('warn', `${notice.table} (${notice.resource}): ${notice.message}`);
    }
    for (const adoption of tables.adoptions) {
      io.log(
        'info',
        `${'adopt'.padEnd(8)} ${'table'.padEnd(9)} ${adoption.table} (${adoption.resource}) after approval${adoption.replaced_comment === null ? '' : `, replacing the comment "${adoption.replaced_comment}"`}`,
      );
    }
    for (const step of tables.steps) {
      io.log('info', `${'planned'.padEnd(8)} ${'table'.padEnd(9)} ${step.description}`);
    }
    for (const release of tables.releases) {
      io.log('info', `${'released'.padEnd(8)} ${'table'.padEnd(9)} ${release.description}`);
    }
  }
  return response;
}
