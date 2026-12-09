import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DeploymentAuthor } from '@noemata/cwd/deployment/revision';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import {
  batchedCatalogPlanner,
  type CatalogPlanner,
} from '@noemata/frames/shared/catalog/catalog_planner.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { previewDeployment } from './preview_deployment.ts';

export interface PublicationCatalogPlannerOptions {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  resourceChecks: ResourceChecks;
  credentials: CredentialClient | null;
  /** Recorded on the planned revision, which the planner stores nowhere. */
  author: DeploymentAuthor;
  noemataVersion: string | null;
}

/**
 * A planner that previews the publication of the draft and compares the
 * objects in the selected files, one preview for the plans of one filter that
 * are requested together.
 */
export function publicationCatalogPlanner(
  options: PublicationCatalogPlannerOptions,
): CatalogPlanner {
  return batchedCatalogPlanner((kinds, filter, signal) =>
    previewDeployment({
      draft: options.draft,
      history: options.history,
      author: options.author,
      noemataVersion: options.noemataVersion,
      resourceChecks: options.resourceChecks,
      credentials: options.credentials,
      selection: { changed: false, filter, kinds },
      validate: false,
      // A catalog plan compares definitions and does not read the database.
      tables: null,
      // The settings file declares no objects.
      signal,
    }),
  );
}
