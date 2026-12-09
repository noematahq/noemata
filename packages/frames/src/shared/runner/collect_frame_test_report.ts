import { describeError } from '@noemata/std/error.ts';
import { frameOutcomeFailed } from './frame_outcome_failed.ts';
import type { FrameTestOutcome, FrameTestReport } from './test_frames.ts';
import { captureUnhandledErrors } from './unhandled_error_capture.ts';

/** Collects concurrent escaped errors once for the suite; sequential renders attribute their own. */
export async function collectFrameTestReport(
  concurrency: number,
  run: () => Promise<FrameTestOutcome[]>,
): Promise<FrameTestReport> {
  const escaped = new Set<unknown>();
  const release =
    concurrency > 1 ? captureUnhandledErrors((error) => escaped.add(error)) : () => {};
  let outcomes: FrameTestOutcome[];
  try {
    outcomes = await run();
  } finally {
    // RxJS schedules unhandled errors on the next turn, including during teardown.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release();
  }
  const unhandledErrors = [...escaped].map((error) => describeError(error));
  return {
    ok: unhandledErrors.length === 0 && !outcomes.some(frameOutcomeFailed),
    outcomes,
    unhandledErrors,
  };
}
