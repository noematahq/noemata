import type { FrameTestOutcome } from './test_frames.ts';

/**
 * Whether an outcome counts as a failure: not skipped, and either unsettled,
 * carrying errors, or naming a view table that doesn't resolve. Kept apart from
 * `test_frames.ts` so a progress reporter can use it without loading
 * the render path.
 */
export function frameOutcomeFailed(outcome: FrameTestOutcome): boolean {
  return (
    outcome.skipped === undefined &&
    (!outcome.settled || outcome.errors.length > 0 || (outcome.viewIssues ?? []).length > 0)
  );
}
