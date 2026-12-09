import type { DeploymentAuthor } from '@noemata/cwd/deployment/revision';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type {
  PreviewOptions,
  PreviewResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { previewResponse } from '@noemata/deployment/publication/publication_response.ts';
import { serializeTablesPlan } from '@noemata/deployment/publication/serialize_resource_plan.ts';
import type { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { previewDeployment } from '@noemata/deployment/publication/preview_deployment.ts';
import { listFilter } from '@noemata/frames/shared/commands/list_commands.ts';
import { OBJECT_KINDS } from '@noemata/frames/shared/catalog/object_keys.ts';
import type { APIRequestFileLayers } from '@noemata/deployment/storage/server_file_storage.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';

export interface PreviewRequestDraftOptions {
  layers: Pick<APIRequestFileLayers, 'draft' | 'history'>;
  body: PreviewOptions;
  /** Recorded on the planned revision; a preview stores nothing. */
  author: DeploymentAuthor;
  noemataVersion: string | null;
  /** The resource checks of the server's database driver. */
  resourceChecks: ResourceChecks;
  /** Checks credentials for the requesting user. */
  credentials: CredentialClient;
  /**
   * Compares the `table` entries with the database catalog as the requesting
   * user. `null` when the backend is not ClickHouse.
   */
  installer: ClickHouseResourceInstaller | null;
  signal: AbortSignal;
}

/**
 * Handles `POST /internal/deployment/preview`. Compares the requesting user's
 * draft with the served revision, validates selected files unless
 * `body.validate` is `false`, and compares `table` entries with the database
 * catalog. The request writes nothing. The server's publication adopts no
 * table, so each table that a publication would adopt is reported as a
 * refusal.
 */
export async function previewRequestDraft(
  options: PreviewRequestDraftOptions,
): Promise<PreviewResponse> {
  const { layers, body, installer, signal } = options;
  const preview = await previewDeployment({
    draft: layers.draft,
    history: layers.history,
    // A server publication keeps the served settings file, which only `noemata publish` and `noemata init` write.
    author: options.author,
    noemataVersion: options.noemataVersion,
    resourceChecks: options.resourceChecks,
    credentials: options.credentials,
    selection: {
      changed: body.changed === true,
      filter: listFilter(body),
      kinds: body.kinds ?? OBJECT_KINDS,
    },
    validate: body.validate !== false,
    tables:
      installer === null
        ? null
        : async (declarations, held) =>
            serializeTablesPlan(await installer.planTables(declarations, held)),
    signal,
  });
  return previewResponse(preview);
}
