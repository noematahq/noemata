import { serializeResourcePlan } from '@noemata/deployment/publication/serialize_resource_plan.ts';
import type { PublicationResourcePlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import type { DeploymentAuthor } from '@noemata/cwd/deployment/revision';
import { publicationResources } from '@noemata/clickhouse/shared/db/resources/publication_resources.ts';
import {
  NO_ADOPTIONS,
  type ClickHouseResourceInstaller,
} from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import type { ResourceInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type {
  PublishOptions,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { publicationResponse } from '@noemata/deployment/publication/publication_response.ts';
import type { APIRequestFileLayers } from '@noemata/deployment/storage/server_file_storage.ts';
import { publishDeployment } from '@noemata/deployment/publication/publish_deployment.ts';
import type { WorkflowStore } from '@noemata/workflows/server/store/workflow_store.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { Logger } from '@noemata/telemetry/logger';

export interface PublishRequestDraftOptions {
  layers: Pick<APIRequestFileLayers, 'draft' | 'history'>;
  body: PublishOptions;
  author: DeploymentAuthor;
  noemataVersion: string | null;
  /**
   * Installs the database resources the revision declares, as the
   * requesting user, or `null` when the backend is not ClickHouse.
   */
  resources: { installer: ClickHouseResourceInstaller; lock: ResourceInstallLock } | null;
  /** The resource checks of the server's database driver, which validation runs. */
  resourceChecks: ResourceChecks;
  /** Checks credentials for the requesting user. */
  credentials: CredentialClient;
  /** The deployment's workflow state, which the publication reads and records deletions in. */
  workflowStore: WorkflowStore;
  /** Receives the deletions the publication could not record. */
  logger: Logger;
  signal: AbortSignal;
}

/**
 * Handles `POST /internal/deployment/publish`. Publishes the requesting
 * user's draft with `publishDeployment`, with the same options and defaults as
 * `noemata publish`, and returns the outcome with every validation finding.
 * Without `adopt_tables`, a plan that adopts a table throws
 * `TableAdoptionRequiredError`, in a dry run too.
 * A draft with an unresolved conflict is refused, in a dry run too. With
 * `resources`, the revision's database resources are installed before the
 * head moves, under the requesting user's grants; a dry run plans them.
 */
export async function publishRequestDraft(
  options: PublishRequestDraftOptions,
): Promise<PublishResponse> {
  const { layers, body, signal } = options;
  let resources: PublicationResourcePlan | null = null;
  const published = await publishDeployment({
    draft: layers.draft,
    history: layers.history,
    // A server publication keeps the served settings file, which only `noemata publish` and `noemata init` write.
    author: options.author,
    message: body.message,
    noemataVersion: options.noemataVersion,
    dryRun: body.dry_run === true,
    bumpRequiredVersion: body.bump_required_version ?? false,
    validate: body.validate ?? true,
    resourceChecks: options.resourceChecks,
    credentials: options.credentials,
    workflowStore: options.workflowStore,
    install:
      options.resources === null
        ? null
        : publicationResources({
            ...options.resources,
            credentials: options.credentials,
            adoption: body.adopt_tables === true ? { all: {} } : NO_ADOPTIONS,
            onPlan: (plan, retiring) => {
              resources = serializeResourcePlan(plan, retiring);
            },
          }),
    signal,
  });
  for (const { ref, error } of published.deletions?.failed ?? []) {
    options.logger.warn(`Could not record the deletion of ${ref}, so its open alerts stay firing`, {
      error,
    });
  }
  return publicationResponse(published, resources);
}
