import type { Logger } from '@noemata/telemetry/logger';
import type { FrameTestEvent } from '@noemata/frames/shared/runner/test_frames.ts';
import { selectAffectedFrames, type AffectedFrameOptions } from '../checks/selection.ts';
import type { AffectedCheckOutcome } from '../checks/outcome.ts';
import { validateSelection } from '../validate/validate_affected.ts';
import { formatFrameTestFailures, formatWorkflowFailures } from './report_outcomes.ts';
import type { TestConfiguration } from './configuration.ts';
import type { WorkflowTestEvent } from './test_workflows.ts';

export interface TestAffectedFramesOptions extends AffectedFrameOptions, TestConfiguration {
  logger: Logger;
  onEvent?: (event: FrameTestEvent) => void;
  onWorkflowEvent?: (event: WorkflowTestEvent) => void;
  onGuideEvent?: (event: FrameTestEvent) => void;
}

/**
 * Validates affected files by rendering frames and workflow guides, and
 * previewing workflows. The tests are aborted when publication would refuse
 * a `table` entry of the checkout. The notices and the pending tables of the
 * comparison with the database are returned as test warnings.
 */
export async function testAffectedFrames(
  options: TestAffectedFramesOptions,
): Promise<AffectedCheckOutcome> {
  const selection = await selectAffectedFrames(options);
  if (!('selected' in selection)) {
    return selection;
  }
  const diagnostics = await validateSelection(selection.selected);
  if (diagnostics.validation.errors.length > 0) {
    return { completed: diagnostics };
  }
  const { only: paths } = selection.selected;
  const {
    project,
    logger,
    cases,
    routes,
    maxWindowMs,
    concurrency,
    roundTimerange,
    triggers,
    onEvent,
    onWorkflowEvent,
    onGuideEvent,
  } = options;
  // Load the test engine after static validation succeeds.
  const { runFramePhase, runGuidePhase, runWorkflowPhase, withTestEngine } =
    await import('./run_tests.ts');
  const { ProjectDBUnavailableError } = await import('../project/db/project_db_errors.ts');
  const { UnsupportedResourcesError } =
    await import('@noemata/clickhouse/shared/db/resources/resource_install_errors.ts');
  const { formatDeclaredTables } = await import('./declared_tables.ts');

  const renderOptions = {
    project,
    logger,
    cases,
    routes,
    maxWindowMs,
    concurrency,
    roundTimerange,
    triggers,
    only: paths,
    onEvent,
  };
  try {
    return await withTestEngine(
      project,
      logger,
      selection.selected.store,
      async ({ dbEngine, signal, checkCredential, store, tables }) => {
        const frame = await runFramePhase(dbEngine, signal, { ...renderOptions, store });
        if (!frame.ok) {
          return { aborted: { reason: frame.reason } };
        }
        const workflowReport = await runWorkflowPhase(dbEngine, signal, {
          checkCredential,
          store,
          logger,
          only: paths,
          maxWindowMs,
          concurrency,
          onWorkflowEvent,
        });
        const guideReport = await runGuidePhase(dbEngine, signal, {
          store,
          only: paths,
          maxWindowMs,
          roundTimerange,
          triggers,
          concurrency,
          onGuideEvent,
        });
        return {
          completed: {
            validation: diagnostics.validation,
            tests: {
              errors: [
                ...formatFrameTestFailures(frame.report, {
                  projectDir: project.dir,
                  cwd: options.cwd,
                }),
                ...formatWorkflowFailures(workflowReport, {
                  projectDir: project.dir,
                  cwd: options.cwd,
                }),
                ...formatFrameTestFailures(guideReport, {
                  projectDir: project.dir,
                  cwd: options.cwd,
                }),
              ],
              warnings: formatDeclaredTables(tables),
            },
          },
        };
      },
    );
  } catch (error) {
    // A refused `table` entry stops the tests with the message publication prints.
    if (ProjectDBUnavailableError.is(error) || UnsupportedResourcesError.is(error)) {
      return { aborted: { reason: error.message } };
    }
    throw error;
  }
}
