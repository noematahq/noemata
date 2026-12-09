import { checkDraft } from '@noemata/deployment/publication/check_draft.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { frameOutcomeFailed } from '@noemata/frames/shared/runner/frame_outcome_failed.ts';
import type { APIRequestFileLayers } from '@noemata/deployment/storage/server_file_storage.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type {
  ValidationResponse,
  ValidationUpdateDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';

export interface CheckRequestDraftOptions {
  layers: Pick<APIRequestFileLayers, 'draft' | 'history'>;
  /** Opens the engine that an online validation renders each frame with, as the requesting user. */
  openEngine: () => Promise<DBEngine>;
  /** Whether to render each frame against the live backend after a clean static validation. */
  online: boolean;
  /** The resource checks of the server's database driver. */
  resourceChecks: ResourceChecks;
  /** Checks credentials for the requesting user. */
  credentials: CredentialClient;
  /** Receives the static findings and the render progress of an online validation. */
  onUpdate: (update: ValidationUpdateDTO) => void;
  signal: AbortSignal;
}

/**
 * Handles `POST /internal/deployment/validate` and `POST
 * /internal/deployment/test`. Validates the requesting user's draft with the
 * draft's version of every conflict. With `online`, each frame is also
 * rendered against the live backend once the static validation finds no
 * errors.
 */
export async function checkRequestDraft(
  options: CheckRequestDraftOptions,
): Promise<ValidationResponse> {
  const { layers, openEngine, online, signal } = options;
  let failed = 0;
  const report = await checkDraft({
    draft: layers.draft,
    history: layers.history,
    // A server publication keeps the served settings file, which only `noemata publish` and `noemata init` write.
    resourceChecks: options.resourceChecks,
    credentials: options.credentials,
    checks: !online
      ? { validate: {} }
      : {
          test: {
            openEngine,
            onValidated: (issues) => options.onUpdate({ validated: { issues: [...issues] } }),
            onEvent: (event) => {
              if ('started' in event) {
                const { target, label, index, total } = event.started;
                options.onUpdate({
                  progress: { target, state: label, index, total, failed },
                });
              } else if (frameOutcomeFailed(event.finished.outcome)) {
                failed += 1;
              }
            },
          },
        },
    signal,
  });
  return { ok: report.ok, issues: report.issues };
}
