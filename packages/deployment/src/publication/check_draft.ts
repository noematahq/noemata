import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { readDraftState } from '@noemata/cwd/deployment/draft_state';
import { layerDraft } from '@noemata/cwd/deployment/publication';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { withScopedSignal } from '@noemata/std/abort.ts';
import { testPublication, type PublicationTestOptions } from './test_publication.ts';
import { validatePublication, type PublicationCheckReport } from './validate_publication.ts';

export interface CheckDraftOptions {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  /** The resource checks of the host's database driver. */
  resourceChecks: ResourceChecks;
  /** Checks the credentials that the draft's secret declarations select. */
  credentials: CredentialClient | null;
  /** Static validation, or validation followed by rendering each frame with the host's engine. */
  checks: { validate: {} } | { test: PublicationTestOptions };
  signal: AbortSignal;
}

/**
 * Validates the revision a publication of the draft would make, with the
 * draft's version of every conflict. The check reads the draft and the served
 * revision and writes nothing. A draft without changes is checked like any
 * other.
 */
export function checkDraft(options: CheckDraftOptions): Promise<PublicationCheckReport> {
  // The signal is scoped to this call, so the reads of the layered directory end with it.
  return withScopedSignal(options.signal, async (signal) => {
    const { draft, history } = options;
    const state = await readDraftState({ draft, history, signal });
    const { directory, local } = await layerDraft({
      draft,
      history,
      state,
      conflicts: 'ours',
      contents: null,
      signal,
    });
    const selection = {
      directory,
      local,
      resources: options.resourceChecks,
      credentials: options.credentials,
      only: null,
      draft: draft.id,
      signal,
    };
    return 'test' in options.checks
      ? testPublication({ ...selection, ...options.checks.test })
      : (await validatePublication(selection)).report;
  });
}
