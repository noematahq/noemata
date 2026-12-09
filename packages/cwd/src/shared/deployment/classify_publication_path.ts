/**
 * A path that changed in both the draft and the deployment since the draft's
 * base. `kind` is one of:
 * - `both-edited`: both changed the file.
 * - `both-added`: the path did not exist at the base, and both added it.
 * - `first-run-divergent`: the draft has a file with no known base, and the
 *   deployment has a different version.
 * - `edited-locally-deleted-remotely`: the draft changed a file that the
 *   deployment deleted.
 * - `deleted-locally-edited-remotely`: the draft deleted a file that the
 *   deployment changed.
 */
export interface PublicationConflict {
  kind:
    | 'both-edited'
    | 'both-added'
    | 'first-run-divergent'
    | 'edited-locally-deleted-remotely'
    | 'deleted-locally-edited-remotely';
  path: string;
}

/**
 * What a publication does with one path of a draft:
 * - `publish`: the draft's file, or its deletion, goes into the revision.
 * - `unchanged`: the draft and the served revision have the same version.
 * - `behind`: the revision keeps the deployment's version. The draft still
 *   has the base version, or deleted a path that did not exist at the base,
 *   and the deployment changed the path after the base.
 * - `conflict`: the path changed in both the draft and the deployment.
 */
export type PublicationPathOutcome =
  'publish' | 'unchanged' | 'behind' | { conflict: PublicationConflict['kind'] };

/**
 * Classifies one path of a draft by three hashes. `draft` is the hash of the
 * draft's file, or `null` when the draft deleted it. `base` is the hash at the
 * draft's base (see `DraftBases`), `null` when the path did not exist at the
 * base, or `undefined` when the base is unknown. `head` is the hash in the
 * served revision, or `null` when the revision does not have the path.
 */
export function classifyPublicationPath(
  draft: string | null,
  base: string | null | undefined,
  head: string | null,
): PublicationPathOutcome {
  if (draft === head) {
    return 'unchanged';
  }
  if (draft === null) {
    if (head === null) {
      return 'unchanged';
    }
    if (base === undefined || head === base) {
      return 'publish';
    }
    return base === null ? 'behind' : { conflict: 'deleted-locally-edited-remotely' };
  }
  if (base === undefined) {
    return head === null ? 'publish' : { conflict: 'first-run-divergent' };
  }
  if (draft === base) {
    return 'behind';
  }
  if (head === base) {
    return 'publish';
  }
  if (base === null) {
    return { conflict: 'both-added' };
  }
  return { conflict: head === null ? 'edited-locally-deleted-remotely' : 'both-edited' };
}
