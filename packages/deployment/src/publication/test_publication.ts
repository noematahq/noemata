import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { testFrames, type FrameTestEvent } from '@noemata/frames/shared/runner/test_frames.ts';
import { frameOutcomeFailed } from '@noemata/frames/shared/runner/frame_outcome_failed.ts';
import { validationPathOf } from '@noemata/frames/shared/store/validation_diagnostics.ts';
import { DEFAULT_TEST_MAX_WINDOW_MS } from '@noemata/frames/shared/runner/test_window.ts';
import {
  type PublicationCheckReport,
  type PublicationIssue,
  type ValidatePublicationOptions,
  validatePublication,
} from './validate_publication.ts';

export interface PublicationTestOptions {
  openEngine: () => Promise<DBEngine>;
  onValidated: ((issues: readonly PublicationIssue[]) => void) | null;
  onEvent: ((event: FrameTestEvent) => void) | null;
}

export interface TestPublicationOptions
  extends ValidatePublicationOptions, PublicationTestOptions {}

/** Validates a planned revision before testing its frames against the live backend. */
export async function testPublication(
  options: TestPublicationOptions,
): Promise<PublicationCheckReport> {
  const { store, report } = await validatePublication(options);
  if (!report.ok) {
    return report;
  }
  const issues = [...report.issues];
  options.signal.throwIfAborted();
  options.onValidated?.([...issues]);
  const tests = await testFrames({
    frameStore: store,
    dbEngine: await options.openEngine(),
    maxWindowMs: DEFAULT_TEST_MAX_WINDOW_MS,
    roundTimerange: true,
    triggers: true,
    onEvent: options.onEvent ?? undefined,
    signal: options.signal,
  });
  const tree = store.getFrameTree();
  for (const outcome of tests.outcomes.filter(frameOutcomeFailed)) {
    // A failure without an authored source position is reported at line 1 of the target's file.
    const failed = (
      message: string,
      pointer: string | null,
      source: { path: string; line: number; column: number } | null,
    ): PublicationIssue => ({
      target: outcome.target,
      ...(source ?? { path: validationPathOf(tree, outcome.target), line: 1, column: 1 }),
      severity: 'error',
      message,
      pointer,
      snippet: null,
      state: outcome.label,
    });
    for (const issue of outcome.viewIssues ?? []) {
      issues.push(failed(`view table "${issue.table}": ${issue.message}`, null, null));
    }
    for (const error of outcome.errors) {
      issues.push(failed(error.message, error.pointer ?? null, error.source ?? null));
    }
    if (!outcome.settled) {
      issues.push(
        failed(
          outcome.pendingNodes.length > 0
            ? `did not settle: ${outcome.pendingNodes.join(', ')}`
            : 'did not settle',
          null,
          null,
        ),
      );
    }
  }
  return { ok: tests.ok, issues };
}
