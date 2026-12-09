import { isTombstone, type TreeEntry } from '../file_layer/tree.ts';
import {
  classifyPublicationPath,
  type PublicationPathOutcome,
} from './classify_publication_path.ts';
import type { DraftState } from './draft_state.ts';

/**
 * Classifies one entry of a draft by its hash in the draft, at the draft's
 * base, and in the served revision (see `classifyPublicationPath`).
 *
 * Integration files follow their pack manifest. A manifest that would
 * conflict is published with its listed files. When the publication keeps
 * the deployment's manifest, its files are `behind`. Files already matching
 * the deployment remain `unchanged`.
 */
export function classifyDraftPath(state: DraftState, entry: TreeEntry): PublicationPathOutcome {
  const outcome = outcomeOf(state, entry.path, isTombstone(entry) ? null : entry.hash);
  const manifestPath = state.integrationFiles.get(entry.path);
  if (manifestPath === undefined || outcome === 'unchanged') {
    return outcome;
  }
  if (manifestPath === entry.path) {
    return typeof outcome === 'object' ? 'publish' : outcome;
  }
  return classifyManifest(state, manifestPath) === 'publish' ? 'publish' : 'behind';
}

/** Returns the outcome of the pack manifest associated with an integration file. */
function classifyManifest(state: DraftState, manifestPath: string): PublicationPathOutcome {
  const entry = state.listing.published.get(manifestPath);
  // `readIntegrationFiles` maps a file to a manifest the draft lacks only when the draft deleted it.
  const outcome = outcomeOf(
    state,
    manifestPath,
    entry === undefined || isTombstone(entry) ? null : entry.hash,
  );
  return typeof outcome === 'object' ? 'publish' : outcome;
}

function outcomeOf(state: DraftState, path: string, draft: string | null): PublicationPathOutcome {
  return classifyPublicationPath(
    draft,
    state.bases.get(path),
    state.base.content.entries.get(path)?.hash ?? null,
  );
}
