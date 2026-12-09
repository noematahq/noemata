import path from 'node:path';
import * as clack from '@clack/prompts';
import { gracefulExit } from 'exit-hook';
import type { Logger } from '@noemata/telemetry/logger';
import { resolveProject } from '../project/resolve_project.ts';
import { changedDraftPaths } from '../validate/changed_draft_paths.ts';
import { renderCheckDiagnostics } from '../validate/format_diagnostics.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import type { AffectedFrameOptions } from './selection.ts';
import type { AffectedCheckOutcome } from './outcome.ts';
import type { ProgressOptions } from './progress_options.ts';
import { startCheckProgress, type CheckProgress } from './progress.ts';

/** File selection and reporting options shared by validate and test. */
export interface FileCheckOptions {
  signal: AbortSignal;
  progress: ProgressOptions;
  fileInputs: string[];
  changed: boolean;
  projectDir?: string;
  overrides?: boolean;
  logger: Logger;
}

interface FileCheckReport {
  title: string;
  running: string;
  finished: string;
  scope: string;
  success: string;
}

/** Resolves manual file inputs, runs the supplied operation, and reports its diagnostics. */
export async function runFileChecks(
  options: FileCheckOptions,
  report: FileCheckReport,
  check: (
    selection: AffectedFrameOptions,
    progress: CheckProgress,
  ) => Promise<AffectedCheckOutcome>,
): Promise<void> {
  const project = await resolveProject({
    cwd: process.cwd(),
    interactive: false,
    projectDir: options.projectDir,
  });
  const changed = options.changed ? await changedDraftPaths(project.dir, options.signal) : [];
  const fileInputs = [
    ...new Set([...options.fileInputs, ...changed.map((file) => path.resolve(project.dir, file))]),
  ];
  if (fileInputs.length === 0) {
    clack.outro('No changed draft files.');
    return;
  }
  clack.intro(`${report.title}: ${project.name}`);
  // Closes the database connections that credential status checks open.
  await using resources = new AsyncDisposableStack();
  const progress = startCheckProgress(report.running, options.progress);
  let outcome: AffectedCheckOutcome;
  try {
    outcome = await check(
      {
        project,
        fileInputs,
        cwd: process.cwd(),
        overrides: options.overrides,
        credentials: createProjectCredentialClient(project, options.logger, resources),
        signal: options.signal,
      },
      progress,
    );
  } catch (error) {
    progress.stop('Checks failed.');
    throw error;
  }
  progress.stop(report.finished);
  if ('noMatch' in outcome) {
    clack.outro('None of the given files matched a workspace path.');
    return;
  }
  if ('noFrames' in outcome) {
    clack.outro('No frames affected by the given files.');
    return;
  }
  if ('aborted' in outcome) {
    clack.log.error(outcome.aborted.reason);
    clack.outro('Tests aborted.');
    gracefulExit(1);
    return;
  }
  const { errors, errorCount, warnings } = renderCheckDiagnostics(outcome.completed, {
    projectDir: project.dir,
    cwd: process.cwd(),
  });
  for (const warning of warnings) {
    clack.log.warn(warning);
  }
  if (errors.length === 0) {
    clack.outro(report.success);
    return;
  }
  for (const error of errors) {
    clack.log.error(error);
  }
  clack.outro(
    `Found ${errorCount} issue${errorCount === 1 ? '' : 's'} in the affected ${report.scope}.`,
  );
  gracefulExit(1);
}
