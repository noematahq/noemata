import type {
  ConflictKindDTO,
  ConflictSideDTO,
  PublishChangeDTO,
  PublishIssueDTO,
  PublishProgressDTO,
  PreviewObjectsDTO,
  PreviewUnresolvedDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';

/** A path the publication adds, modifies, or deletes. */
export type PublishChange = PublishChangeDTO;

/** A path changed in both the user's draft and the deployment since their shared base. */
export interface PublishConflict {
  path: string;
  kind: ConflictKindDTO;
}

/** Identifies which version to keep for a conflict: the draft (`ours`) or deployment (`theirs`). */
export type ConflictSide = ConflictSideDTO;

/** A validation finding for one frame of the planned revision. */
export type PublishIssue = PublishIssueDTO;

/** The frame state an online validation is rendering and its position in the validation. */
export type PublishProgress = PublishProgressDTO;

/** The objects a publication changes, from the publication preview. */
export interface PublishObjects {
  changes: PreviewObjectsDTO;
  /** Files whose objects the preview could not compare. */
  unresolved: readonly PreviewUnresolvedDTO[];
}

/**
 * The state of one validation of the draft:
 *
 * - `idle`: the validation has not run for the current draft.
 * - `checking`: validation is running. `progress` is the frame state an online
 *   validation is rendering, or `null` before the first frame state and for
 *   the schema validation.
 * - `checked`: validation finished with these findings.
 * - `failed`: validation could not run. `message` is the server's explanation.
 */
export type PublishValidation =
  | { idle: Record<string, never> }
  | { checking: { progress: PublishProgress | null } }
  | { checked: { issues: readonly PublishIssue[] } }
  | { failed: { message: string } };

/**
 * Where the page is in the publish flow:
 *
 * - `ready`: no publication is running.
 * - `publishing`: the publication request is running.
 * - `published`: the deployment serves the user's changes.
 * - `stale`: another user published after the page planned the publication.
 *   The page shows the new plan.
 * - `failed`: the server refused the request, for example for missing
 *   database grants. `message` is the server's explanation.
 */
export type PublishPhase =
  | { ready: Record<string, never> }
  | { publishing: Record<string, never> }
  | { published: { count: number } }
  | { stale: Record<string, never> }
  | { failed: { message: string } };

/**
 * The state of a publication plan section:
 *
 * - `loading`: the plan is being read.
 * - `ready`: the section data is available.
 * - `failed`: the section could not be read. `message` contains the server's explanation.
 */
export type PublishPlanned<T> =
  { loading: Record<string, never> } | { ready: T } | { failed: { message: string } };
