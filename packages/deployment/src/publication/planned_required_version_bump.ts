import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import type { DraftState } from '@noemata/cwd/deployment/draft_state';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { layerDraft } from '@noemata/cwd/deployment/publication';
import {
  lowestPublishableSchemaVersion,
  type RequiredVersionBump,
  requiredVersionBumpOf,
} from '@noemata/cwd/deployment/schema_version';
import { withScopedSignal } from '@noemata/std/abort.ts';
import { lowestAcceptingSchemaVersion } from '../schema_versions/lowest_schema_version.ts';
import { revisionSchemaOf } from '../schema_versions/revision_schema.ts';

/**
 * Returns the compatibility bump for publishing `draft`, or `null` when the
 * draft preserves the served schema version and hash. Plans the draft over
 * the served revision with the deployment's version of every conflict, as a
 * publication without `accept` does.
 */
export function plannedRequiredVersionBump(options: {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  /** The draft and served revision, as `readDraftState` read them. */
  state: DraftState;
  signal: AbortSignal;
}): Promise<RequiredVersionBump | null> {
  const { draft, history, state } = options;
  // The signal is scoped to this call, so the reads of the layered directory end with it.
  return withScopedSignal(options.signal, async (signal) => {
    const { base, directory } = await layerDraft({
      draft,
      history,
      state,
      conflicts: 'theirs',
      // The settings file has no schema, so it does not change the schema version.
      contents: null,
      signal,
    });
    const version = await lowestAcceptingSchemaVersion({
      directory,
      from: lowestPublishableSchemaVersion(base.revision.schema_version),
      signal,
    });
    return requiredVersionBumpOf(base.revision, revisionSchemaOf(version));
  });
}
