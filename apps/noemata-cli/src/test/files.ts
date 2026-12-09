import { runFileChecks, type FileCheckOptions } from '../checks/files.ts';
import type { TestConfiguration } from './configuration.ts';
import { testAffectedFrames } from './test_affected.ts';

export type TestFilesOptions = FileCheckOptions & TestConfiguration;

/** Validates and tests files affected by manual path, glob, or draft selection. */
export async function runFilesTests(options: TestFilesOptions): Promise<void> {
  await runFileChecks(
    options,
    {
      title: 'Test files',
      running: 'Testing affected frames and workflows…',
      finished: 'Tests finished.',
      scope: 'frames and workflows',
      success: 'Affected frames and workflows passed their tests.',
    },
    (selection, progress) =>
      testAffectedFrames({
        ...options,
        ...selection,
        onEvent: progress.onEvent,
        onWorkflowEvent: progress.onWorkflowEvent,
        onGuideEvent: progress.onGuideEvent,
      }),
  );
}
