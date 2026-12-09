import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { readDraftState } from '@noemata/cwd/deployment/draft_state';
import { planDraftUpdateOf, type DraftUpdatePlan } from '@noemata/cwd/deployment/draft_update';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import {
  describeRequiredVersionBump,
  type RequiredVersionBump,
} from '@noemata/cwd/deployment/schema_version';
import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { plannedRequiredVersionBump } from './planned_required_version_bump.ts';

/**
 * Returns the draft's changes and conflicts against the latest revision,
 * paths the draft would take from that revision, and any required Noemata
 * version bump. The bump reads authored files only when the draft has changes
 * and the deployment is behind this build's schema version.
 */
export async function readDraftStatus(options: {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  signal: AbortSignal;
}): Promise<DraftStatusResponse> {
  const { draft, history, signal } = options;
  const state = await readDraftState({ draft, history, signal });
  const plan = planDraftUpdateOf(draft, state);
  const bump =
    plan.kept.length === 0
      ? null
      : await plannedRequiredVersionBump({ draft, history, state, signal });
  return draftStatus(plan, bump);
}

/**
 * Converts a planned update and required version bump to a draft status
 * response.
 */
export function draftStatus(
  plan: DraftUpdatePlan,
  bump: RequiredVersionBump | null,
): DraftStatusResponse {
  return {
    revision: { id: plan.revision.id, generation: plan.revision.generation },
    changes: plan.kept.map(({ path, draft, revision }) => ({
      path,
      draft,
      revision,
      kind: revision === null ? 'added' : draft === null ? 'deleted' : 'modified',
    })),
    conflicts: plan.conflicts.map(({ path, draft, revision, kind }) => ({
      path,
      draft,
      revision,
      kind,
    })),
    local: [...plan.local],
    behind: plan.take.map(({ path }) => path).sort(),
    required_version_bump: bump === null ? null : describeRequiredVersionBump(bump),
  };
}
