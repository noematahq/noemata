import * as clack from '@clack/prompts';
import { gracefulExit } from 'exit-hook';
import {
  testFrames,
  type FrameTestEvent,
  type FrameTestReport,
} from '@noemata/frames/shared/runner/test_frames.ts';
import { frameOutcomeFailed } from '@noemata/frames/shared/runner/frame_outcome_failed.ts';
import { UnknownFrameSelectionError } from '@noemata/frames/shared/runner/frame_selection_errors.ts';
import { testGuides } from '@noemata/frames/shared/runner/test_guides.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { UnsupportedResourcesError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDBEngine } from '../project/db/with_project_db_engine.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import type { ProgressOptions } from '../checks/progress_options.ts';
import { startCheckProgress } from '../checks/progress.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import {
  reportOutcomes,
  reportWorkflowOutcomes,
  formatOutcome,
  formatWorkflowOutcome,
  failureSummary,
} from './report_outcomes.ts';
import type { TestConfiguration } from './configuration.ts';
import {
  compareDeclaredTables,
  formatDeclaredTables,
  type DeclaredTableComparison,
} from './declared_tables.ts';
import {
  createCredentialAvailabilityChecker,
  type CheckCredentialAvailability,
} from './credential_availability.ts';
import {
  testWorkflows,
  type WorkflowTestEvent,
  type WorkflowTestReport,
} from './test_workflows.ts';

/** Shared inputs for rendering frames against the project's live backend. */
export interface RunTestsOptions extends TestConfiguration {
  project: Project;
  store: FrameStore;
  logger: Logger;
  /**
   * Explicit set of workspace file paths to render. Used by the changed-files
   * flow (see {@link FrameStore.validateAll}); absent, every frame is rendered.
   * The same set filters the workflow preview phase.
   */
  only?: ReadonlySet<string>;
  /**
   * Progress reporter, called as each frame state renders. Optional: the hook
   * and integration install paths report nothing until they're done.
   */
  onEvent?: (event: FrameTestEvent) => void;
  /** Progress reporter for the workflow phase, with the same optionality as {@link onEvent}. */
  onWorkflowEvent?: (event: WorkflowTestEvent) => void;
  /** Progress reporter for the guide phase, with the same optionality as {@link onEvent}. */
  onGuideEvent?: (event: FrameTestEvent) => void;
}

/** A frame-phase report, or the reason the render couldn't start. */
export type FrameTestResult = { ok: true; report: FrameTestReport } | { ok: false; reason: string };

/** What {@link withTestEngine} opens for the phases of one live test. */
export interface TestSession {
  dbEngine: DBEngine;
  /** Aborted by `Ctrl+C` and when the session ends. */
  signal: AbortSignal;
  checkCredential: CheckCredentialAvailability;
  /**
   * The store that the phases render with: the checked-out store, or the
   * store that reads each pending table as the next publication leaves it
   * (`FrameStore.withPendingTables`).
   */
  store: FrameStore;
  /** The notices and pending tables of the comparison with the database. */
  tables: DeclaredTableComparison;
}

/**
 * Compares the enabled `table` entries of `store` with the project's
 * database ({@link compareDeclaredTables}), opens the project's DB engine
 * under an interrupt-scoped signal, and hands the {@link TestSession} to
 * `fn`. Every live-test entry point uses this session, so a caller that
 * runs its phases sequentially pays one connect and shares one interrupt
 * lifetime across them (a `Ctrl+C` stops them together).
 *
 * Throws the error of a refused `table` entry before `fn` runs, so no phase
 * renders a checkout that publication would refuse.
 */
export async function withTestEngine<T>(
  project: Project,
  logger: Logger,
  store: FrameStore,
  fn: (session: TestSession) => Promise<T>,
): Promise<T> {
  return withProjectDB({ project, logger }, (db) =>
    withInterruptSignal((signal) => {
      // The comparison and the engine connect independently, so both start here.
      const comparing = compareDeclaredTables(db, store, signal);
      // A failed engine connection is thrown first; the await below throws the comparison's error.
      comparing.catch(() => {});
      return withProjectDBEngine({ db }, async (dbEngine) => {
        const tables = await comparing;
        const { entries } = tables.pending;
        const rendered = entries.size === 0 ? store : store.withPendingTables(entries);
        try {
          return await fn({
            dbEngine,
            signal,
            checkCredential: createCredentialAvailabilityChecker(projectCredentialClient(db)),
            store: rendered,
            tables,
          });
        } finally {
          if (rendered !== store) {
            rendered.dispose();
          }
        }
      });
    }),
  );
}

/**
 * Render the selected frames against `dbEngine`, mapping the two
 * "cannot start" conditions (an unreachable backend, an unknown `--route`
 * id) to the {@link FrameTestResult} shape a caller can report on.
 */
export async function runFramePhase(
  dbEngine: DBEngine,
  signal: AbortSignal,
  options: Pick<
    RunTestsOptions,
    | 'store'
    | 'cases'
    | 'routes'
    | 'maxWindowMs'
    | 'concurrency'
    | 'roundTimerange'
    | 'triggers'
    | 'only'
    | 'onEvent'
  >,
): Promise<FrameTestResult> {
  try {
    const report = await testFrames({
      frameStore: options.store,
      dbEngine,
      cases: options.cases,
      routes: options.routes,
      maxWindowMs: options.maxWindowMs,
      concurrency: options.concurrency,
      roundTimerange: options.roundTimerange,
      triggers: options.triggers,
      only: options.only,
      signal,
      onEvent: options.onEvent,
    });
    return { ok: true, report };
  } catch (error) {
    if (UnknownFrameSelectionError.is(error)) {
      // `--files` is the only thing that shrinks the set of routes searched,
      // and it is the CLI layer's flag, so this layer says so.
      const caveat =
        options.only === undefined
          ? ''
          : ' The routes searched are only those the given --files affect, so an id outside that set reads as unknown here.';
      return { ok: false, reason: `${error.message}${caveat}` };
    }
    throw error;
  }
}

/**
 * Preview every discovered workflow against `dbEngine`, using an `emit`
 * sink that counts records without publishing them. The sink is the
 * boundary that decides delivery, so nothing reaches the OTLP collector.
 * Any DB-unavailable failure throws — the enclosing
 * {@link withTestEngine} boundary is where such errors are mapped
 * to the caller's error shape.
 */
export async function runWorkflowPhase(
  dbEngine: DBEngine,
  signal: AbortSignal,
  options: Pick<
    RunTestsOptions,
    'store' | 'logger' | 'only' | 'concurrency' | 'maxWindowMs' | 'onWorkflowEvent'
  > & { checkCredential: CheckCredentialAvailability },
): Promise<WorkflowTestReport> {
  return testWorkflows({
    frameStore: options.store,
    checkCredential: options.checkCredential,
    dbEngine,
    only: options.only,
    signal,
    logger: options.logger,
    concurrency: options.concurrency,
    maxWindowMs: options.maxWindowMs,
    onEvent: options.onWorkflowEvent,
  });
}

/**
 * Renders each selected workflow guide against `dbEngine`. `only` selects
 * workflows by defining file, as in the workflow phase.
 */
export async function runGuidePhase(
  dbEngine: DBEngine,
  signal: AbortSignal,
  options: Pick<
    RunTestsOptions,
    | 'store'
    | 'only'
    | 'concurrency'
    | 'maxWindowMs'
    | 'roundTimerange'
    | 'triggers'
    | 'onGuideEvent'
  >,
): Promise<FrameTestReport> {
  return testGuides({
    frameStore: options.store,
    dbEngine,
    only: options.only,
    maxWindowMs: options.maxWindowMs,
    roundTimerange: options.roundTimerange,
    triggers: options.triggers,
    concurrency: options.concurrency,
    signal,
    onEvent: options.onGuideEvent,
  });
}

/**
 * Render every frame and preview every workflow against the project's live
 * ClickHouse under one shared DB engine and interrupt signal. Assumes static
 * validation has already passed. Prints the notices and the pending tables
 * of the comparison with the database before the first phase. Exits non-zero
 * when a frame fails to settle, a workflow fails its pipeline, the DB engine
 * cannot open, or publication would refuse a `table` entry.
 */
export async function runTests(
  options: RunTestsOptions & { progress: ProgressOptions },
): Promise<void> {
  try {
    await withTestEngine(
      options.project,
      options.logger,
      options.store,
      async ({ dbEngine, signal, checkCredential, store, tables }) => {
        const paths = { projectDir: options.project.dir, cwd: process.cwd() };
        for (const line of formatDeclaredTables(tables)) {
          clack.log.warn(line);
        }
        const frameProgress = startCheckProgress('Rendering frames…', options.progress);
        const frame = await runFramePhase(dbEngine, signal, {
          ...options,
          store,
          onEvent: (event) => {
            frameProgress.onEvent(event);
            if ('finished' in event && frameOutcomeFailed(event.finished.outcome)) {
              frameProgress.report(() =>
                clack.log.error(formatOutcome(event.finished.outcome, paths)),
              );
            }
          },
        });
        frameProgress.stop(frame.ok ? 'Frames rendered.' : 'Rendering aborted.');
        if (!frame.ok) {
          clack.log.error(frame.reason);
          clack.outro('Live testing aborted.');
          gracefulExit(1);
          return;
        }
        const frameSummary = reportOutcomes(frame.report, 'Frame states');

        const workflowProgress = startCheckProgress('Previewing workflows…', options.progress);
        const workflowReport = await runWorkflowPhase(dbEngine, signal, {
          checkCredential,
          ...options,
          store,
          onWorkflowEvent: (event) => {
            workflowProgress.onWorkflowEvent(event);
            if (
              'finished' in event &&
              !event.finished.outcome.ok &&
              event.finished.outcome.skipped === undefined
            ) {
              workflowProgress.report(() =>
                clack.log.error(formatWorkflowOutcome(event.finished.outcome, paths)),
              );
            }
          },
        });
        workflowProgress.stop('Workflow previews complete.');
        for (const [file, errors] of workflowReport.loadErrors) {
          for (const error of errors) {
            clack.log.error(`${file}:1:1 ${error.message}`);
          }
        }
        const workflowSummary = reportWorkflowOutcomes(workflowReport);

        const guideProgress = startCheckProgress('Rendering workflow guides…', options.progress);
        const guideReport = await runGuidePhase(dbEngine, signal, {
          ...options,
          store,
          onGuideEvent: (event) => {
            guideProgress.onGuideEvent(event);
            if ('finished' in event && frameOutcomeFailed(event.finished.outcome)) {
              guideProgress.report(() =>
                clack.log.error(formatOutcome(event.finished.outcome, paths)),
              );
            }
          },
        });
        guideProgress.stop('Workflow guides rendered.');
        // Skipped guide states are counted without individual warnings.
        const guideSummary = reportOutcomes(guideReport, 'Guide states');

        const failures = failureSummary(frame.report, workflowReport, guideReport);
        if (failures.length > 0) {
          clack.log.message(`Failing targets:\n${failures.join('\n')}`);
        }
        clack.outro(`${frameSummary} ${workflowSummary} ${guideSummary}`);
        if (!frame.report.ok || !workflowReport.ok || !guideReport.ok) {
          gracefulExit(1);
        }
      },
    );
  } catch (error) {
    // A refused `table` entry stops the tests with the message publication prints.
    if (ProjectDBUnavailableError.is(error) || UnsupportedResourcesError.is(error)) {
      clack.log.error(error.message);
      clack.outro('Live testing aborted.');
      gracefulExit(1);
      return;
    }
    throw error;
  }
}
