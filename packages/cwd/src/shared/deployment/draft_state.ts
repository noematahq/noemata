import { PUBLISHED_FILES, type DraftBases, type DraftFileLayer } from '../file_layer/file_layer.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import { DeploymentNotInitializedError } from './deployment_errors.ts';
import type { DeploymentHistory } from './deployment_history.ts';
import type { DeploymentRevision, DeploymentSnapshot } from './deployment_revision.ts';
import { readIntegrationFiles } from './integration_files.ts';
import { listDraft, type DraftListing } from './list_draft.ts';

/** The draft and served revision read used to plan an update or publication. */
export interface DraftState {
  /**
   * The draft's listing, with a tombstone for each deletion the draft implies
   * by selecting an integration version (see `IntegrationFiles.deletions`),
   * and an entry for each unchanged file of a changed pack
   * (see `IntegrationFiles.members`).
   */
  listing: DraftListing;
  bases: DraftBases;
  /** The snapshot of the served revision. */
  base: DeploymentSnapshot & { revision: DeploymentRevision };
  /** Draft integration paths mapped to their pack manifest. `classifyDraftPath` applies the manifest's outcome to each path. */
  integrationFiles: ReadonlyMap<string, string>;
}

/** Reads the draft's listing and bases and the served revision's snapshot. Throws `DeploymentNotInitializedError` before the first publication. */
export async function readDraftState(options: {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  signal: AbortSignal;
}): Promise<DraftState> {
  const { draft, history, signal } = options;
  const [listing, bases, base] = await Promise.all([
    listDraft(draft, signal),
    draft.bases(signal),
    history.snapshot(signal),
  ]);
  const { revision } = base;
  if (revision === null) {
    throw new DeploymentNotInitializedError();
  }
  const { files, deletions, members } = await readIntegrationFiles({
    draft,
    history,
    listing,
    bases,
    served: base.content,
    signal,
  });
  const implied = [...deletions, ...members];
  return {
    listing:
      implied.length === 0
        ? listing
        : {
            ...listing,
            published: new Map([
              ...listing.published,
              ...implied.map((entry) => [entry.path, entry] as const),
            ]),
          },
    bases,
    base: { ...base, revision },
    integrationFiles: files,
  };
}

/** An unlisted path whose draft base hash differs from its served-revision hash. */
export interface UnlistedPathBehind {
  path: string;
  base: string | null;
  revision: string | null;
}

/**
 * Returns unlisted paths whose tracked base differs from the served revision.
 * Store drafts read unchanged paths from the deployment and have no such paths.
 */
export function unlistedPathsBehind(
  draft: DraftFileLayer,
  state: DraftState,
): UnlistedPathBehind[] {
  if (!draft.materialized) {
    return [];
  }
  // The paths the draft can hold, including the settings file that only synchronization writes.
  const held = createPathMatcher(draft.serves);
  const published = createPathMatcher(PUBLISHED_FILES);
  const behind: UnlistedPathBehind[] = [];
  for (const [path, base] of state.bases) {
    const revision = state.base.content.entries.get(path)?.hash ?? null;
    if (
      revision !== base &&
      !state.listing.published.has(path) &&
      held(path) &&
      published(path) &&
      !isUnservedDotPath(path)
    ) {
      behind.push({ path, base, revision });
    }
  }
  return behind;
}
