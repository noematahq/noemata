import * as clack from '@clack/prompts';
import { gracefulExit } from 'exit-hook';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { ProgressOptions } from '../checks/progress_options.ts';
import { startCheckProgress } from '../checks/progress.ts';
import { formatDiagnosticsByFile, type DiagnosticPaths } from './format_diagnostics.ts';

/** Validates a store and reports static diagnostics before any live tests run. */
export async function reportValidation(
  store: FrameStore,
  progress: ProgressOptions,
  paths: DiagnosticPaths,
): Promise<{ invalid: {} } | { valid: { warningCount: number } }> {
  const staticProgress = startCheckProgress('Checking frames…', progress);
  let result: Awaited<ReturnType<FrameStore['validateAll']>>;
  try {
    result = await store.validateAll();
  } catch (error) {
    staticProgress.stop('Checking frames failed.');
    throw error;
  }
  // `matched` counts validated files: frames, pages, templates, workflows,
  // and resources files.
  const { ok, matched, diagnostics } = result;
  staticProgress.stop(`Checked ${matched} file${matched === 1 ? '' : 's'}.`);

  // Advisory warnings are shown regardless of pass/fail and never gate.
  for (const block of formatDiagnosticsByFile(diagnostics.warnings, paths)) {
    clack.log.warn(block);
  }
  const warningCount = diagnostics.warnings.length;

  if (!ok) {
    const files = formatDiagnosticsByFile(diagnostics.errors, paths);
    for (const block of files) {
      clack.log.error(block);
    }
    const issueCount = diagnostics.errors.length;
    clack.outro(
      `Found ${issueCount} issue${issueCount === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'}.`,
    );
    gracefulExit(1);
    return { invalid: {} };
  }

  return { valid: { warningCount } };
}
