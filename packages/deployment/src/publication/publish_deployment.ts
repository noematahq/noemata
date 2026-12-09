import type { PublicationWorkflowPlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import {
  publishDraft,
  type PublishDraftOptions,
  type PublishDraftResult,
} from '@noemata/cwd/deployment/publication';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { ALL_CATALOG_FILES } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import { lowestPublishableSchemaVersion } from '@noemata/cwd/deployment/schema_version';
import type {
  WorkflowDeletionMark,
  WorkflowStore,
} from '@noemata/workflows/server/store/workflow_store.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { lowestAcceptingSchemaVersion } from '../schema_versions/lowest_schema_version.ts';
import { revisionSchemaOf } from '../schema_versions/revision_schema.ts';
import { planWorkflows } from './plan_workflows.ts';
import { publicationContents } from './publication_contents.ts';
import { addSchemaKey } from './schema_key.ts';
import { validatePublication, type PublicationCheckReport } from './validate_publication.ts';

export interface PublishDeploymentOptions extends Omit<
  PublishDraftOptions,
  'message' | 'dryRun' | 'validate' | 'schema' | 'contents' | 'rewrite'
> {
  message?: string;
  dryRun?: boolean;
  /**
   * Whether to validate the planned revision before publishing it. Without
   * validation, the revision keeps the served schema version.
   */
  validate: boolean;
  resourceChecks: ResourceChecks;
  /** Checks the credentials that the draft's and the served revision's secret declarations select. */
  credentials: CredentialClient | null;
  /** Reports the validation findings before installation starts. */
  onChecked?(report: PublicationCheckReport): Promise<void>;
  /**
   * The deployment's workflow state. The workflow plan counts the alerts each
   * change retires, and a publication records each deleted workflow's
   * deletion on its position so the scheduler retires its open alerts.
   * `null` when the host cannot read the workflow state areas.
   */
  workflowStore: WorkflowStore | null;
}

export interface PublishDeploymentResult {
  publication: PublishDraftResult;
  /** The comparison of every workflow with the served revision; `null` when conflicts refused the publication. */
  workflows: PublicationWorkflowPlan | null;
  /** Null when validation was skipped, or the draft had conflicts or no changes. */
  checkReport: PublicationCheckReport | null;
  /** Null unless a publication deleted workflows and the host passed `workflowStore`. */
  deletions: WorkflowDeletionRecords | null;
}

/** The outcome of recording deletions on the deleted workflows' positions. */
export interface WorkflowDeletionRecords {
  /** Refs whose positions were marked. A deleted workflow that never ran has no position. */
  recorded: string[];
  /** Refs whose positions could not be marked. Their open alerts stay firing. */
  failed: { ref: string; error: Error }[];
}

/**
 * Publishes a host's draft, or plans the publication in a dry run, with
 * validation and the host's resource installation. The revision records each
 * changed authored file that takes a `$schema` key with that key, and writes
 * the rewritten file to the draft. The publication compares workflow files
 * with the served revision and records deleted workflows.
 */
export async function publishDeployment(
  options: PublishDeploymentOptions,
): Promise<PublishDeploymentResult> {
  let workflows: PublicationWorkflowPlan | null = null;
  let checkReport: PublicationCheckReport | null = null;
  const contents = publicationContents();
  const publication = await publishDraft({
    onPlan: async (plan, signal) => {
      await options.onPlan?.(plan, signal);
      workflows = await planWorkflows(
        plan,
        options.history,
        options.resourceChecks,
        options.credentials,
        options.workflowStore,
        ALL_CATALOG_FILES,
        contents,
        signal,
      );
    },
    migrations: options.migrations,
    refreshSchema: options.refreshSchema,
    draft: options.draft,
    history: options.history,
    contents,
    author: options.author,
    noemataVersion: options.noemataVersion,
    message: options.message ?? 'Publish',
    dryRun: options.dryRun ?? false,
    bumpRequiredVersion: options.bumpRequiredVersion,
    rewrite: addSchemaKey,
    schema: async ({ directory, served }, signal) => {
      const from = lowestPublishableSchemaVersion(served.schema_version);
      return revisionSchemaOf(
        options.validate ? await lowestAcceptingSchemaVersion({ directory, from, signal }) : from,
      );
    },
    validate: options.validate
      ? async ({ directory, local }, signal) => {
          ({ report: checkReport } = await validatePublication({
            directory,
            local,
            resources: options.resourceChecks,
            credentials: options.credentials,
            only: null,
            draft: options.draft.id,
            signal,
          }));
          await options.onChecked?.(checkReport);
          return checkReport.ok;
        }
      : null,
    install: options.install,
    signal: options.signal,
  });
  const deleted =
    (workflows as PublicationWorkflowPlan | null)?.changes.filter(
      (change) => change.kind === 'deleted',
    ) ?? [];
  const deletions =
    'published' in publication && options.workflowStore !== null && deleted.length > 0
      ? await recordDeletions(
          options.workflowStore,
          deleted.map((change) => ({
            workflowRef: change.ref,
            revision: publication.published.revision.id,
            title: change.title,
          })),
        )
      : null;
  return { publication, checkReport, workflows, deletions };
}

async function recordDeletions(
  store: WorkflowStore,
  marks: WorkflowDeletionMark[],
): Promise<WorkflowDeletionRecords> {
  const results = await store.markDeleted(marks);
  return {
    recorded: marks.flatMap(({ workflowRef }, index) => {
      const result = results[index]!;
      return 'success' in result && result.success ? [workflowRef] : [];
    }),
    failed: marks.flatMap(({ workflowRef }, index) => {
      const result = results[index]!;
      return 'error' in result ? [{ ref: workflowRef, error: result.error }] : [];
    }),
  };
}
