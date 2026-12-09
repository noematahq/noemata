import path from 'node:path';
import * as clack from '@clack/prompts';
import { counted } from '@noemata/std/counted.ts';
import { frameOutcomeFailed } from '@noemata/frames/shared/runner/frame_outcome_failed.ts';
import type {
  FrameTestOutcome,
  FrameTestReport,
} from '@noemata/frames/shared/runner/test_frames.ts';
import type { DiagnosticPaths } from '../validate/format_diagnostics.ts';
import { statusLine } from '../terminal/status.ts';
import type { WorkflowTestOutcome, WorkflowTestReport } from './test_workflows.ts';

/**
 * The failing outcomes of an test report as concise, one-per-line strings —
 * for surfaces that print their own summary (the changed-files hook) rather than
 * the interactive clack report. Skipped outcomes are omitted (they are not
 * failures).
 */
export function formatFrameTestFailures(
  report: FrameTestReport,
  paths?: DiagnosticPaths,
): string[] {
  return [
    ...report.unhandledErrors.map(formatUnhandledRenderError),
    ...report.outcomes.filter(frameOutcomeFailed).map((outcome) => formatOutcome(outcome, paths)),
  ];
}

/**
 * The failing workflow outcomes as concise, one-per-line strings — the
 * workflow analogue of {@link formatFrameTestFailures}. Also prepends any
 * load-time errors surfaced by `listWorkflows`.
 */
export function formatWorkflowFailures(
  report: WorkflowTestReport,
  paths?: DiagnosticPaths,
): string[] {
  const lines: string[] = [];
  for (const [path, errors] of report.loadErrors) {
    for (const error of errors) {
      lines.push(`${location({ path, line: 1, column: 1 }, paths)}: ${error.message}`);
    }
  }
  for (const outcome of report.outcomes) {
    if (!outcome.ok && outcome.skipped === undefined) {
      lines.push(formatWorkflowOutcome(outcome, paths));
    }
  }
  return lines;
}

/** Formats an escaped error whose source frame is unknown. */
function formatUnhandledRenderError(message: string): string {
  return `Unhandled render error (source frame unknown): ${message}`;
}

/** Counts outcomes and suite errors, reports escaped errors, and groups skips by reason. */
export function reportOutcomes(report: FrameTestReport, noun: string): string {
  for (const error of report.unhandledErrors) {
    clack.log.error(`${noun}: ${formatUnhandledRenderError(error)}`);
  }
  const failed = report.outcomes.filter(frameOutcomeFailed).length;
  const skipped = reportSkipped(report.outcomes, noun);
  const opened = report.outcomes.reduce((sum, outcome) => sum + (outcome.activations ?? 0), 0);
  return (
    `${noun}: ${report.outcomes.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped.` +
    (report.unhandledErrors.length > 0
      ? ` ${counted(report.unhandledErrors.length, 'unhandled error')}.`
      : '') +
    (opened > 0 ? ` ${counted(opened, 'drawer')} opened.` : '')
  );
}

/** Counts workflow previews, including failures to load a workflow file. */
export function reportWorkflowOutcomes(report: WorkflowTestReport): string {
  for (const outcome of report.outcomes) {
    for (const request of outcome.requests ?? []) {
      clack.log.info(
        `${outcome.ref}: preview ${request.method} ${request.origin} (path, query and values redacted; ${request.bodyBytes} body bytes). Response-dependent steps were not evaluated.`,
      );
    }
    for (const preview of outcome.commands ?? []) {
      clack.log.info(
        `${outcome.ref}: would run \`${preview.command}\` with ${JSON.stringify(preview.args)}. The command did not run, and its outcome row holds no result.`,
      );
    }
    for (const preview of outcome.agentSessions ?? []) {
      clack.log.info(
        `${outcome.ref}: would start ${counted(preview.sessions, 'agent session')} with ${preview.driver} (prompts withheld; ${preview.promptBytes} prompt bytes). No prompts were queued, and later steps were not evaluated.`,
      );
    }
  }
  const emitted = report.outcomes.reduce((sum, outcome) => sum + outcome.emitted, 0);
  const skipped = reportSkipped(report.outcomes, 'workflows');
  const failed = report.outcomes.filter(
    (outcome) => !outcome.ok && outcome.skipped === undefined,
  ).length;
  return (
    `Workflows: ${report.outcomes.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped` +
    (report.loadErrors.size > 0
      ? `, ${counted(report.loadErrors.size, 'file')} failed to load.`
      : '.') +
    (emitted > 0 ? ` ${counted(emitted, 'record')} would have been emitted.` : '')
  );
}

function reportSkipped(outcomes: readonly { skipped?: string }[], noun: string): number {
  const skipped = outcomes.filter((outcome) => outcome.skipped !== undefined);
  for (const [reason, group] of Map.groupBy(skipped, (outcome) => outcome.skipped!)) {
    clack.log.warn(`Skipped ${group.length} ${noun.toLowerCase()}: ${reason}`);
  }
  return skipped.length;
}

export function formatWorkflowOutcome(
  outcome: WorkflowTestOutcome,
  paths?: DiagnosticPaths,
): string {
  const at = outcome.stepIndex !== undefined ? ` [step ${outcome.stepIndex}]` : '';
  const source = outcome.source ?? { path: outcome.path, line: 1, column: 1 };
  return `${location(source, paths)} (${outcome.ref.slice(outcome.ref.lastIndexOf('#'))}${at})\n  • ${outcome.error ?? 'unknown failure'}${pendingLines(outcome.pendingNodes ?? [])}`;
}

export function formatOutcome(outcome: FrameTestOutcome, paths?: DiagnosticPaths): string {
  // View issues first: a table the view can't resolve is usually the cause of
  // whatever the render then reported, not a separate problem.
  const lines = (outcome.viewIssues ?? []).map(
    (issue) => `  • view table "${issue.table}": ${issue.message}`,
  );
  for (const error of outcome.errors) {
    const at = error.source ? ` ${location(error.source, paths)}` : '';
    const opened = error.activator ? ' (opened drawer)' : '';
    lines.push(`  •${at}${opened} ${error.message}`);
  }
  // A frame that didn't settle usually has an error explaining why (a failed
  // query leaves its panel suspended), so report both: the errors above, then
  // which nodes were left pending.
  if (!outcome.settled) {
    const pending = pendingLines(outcome.pendingNodes);
    lines.push(`  • did not settle${pending}`);
  }
  return `${outcome.target} (${outcome.label})\n${lines.join('\n')}`;
}

function location(
  source: { path: string; line: number; column: number },
  paths?: DiagnosticPaths,
): string {
  const file = paths
    ? path.relative(paths.cwd, path.resolve(paths.projectDir, source.path))
    : source.path;
  return `${file}:${source.line}:${source.column}`;
}

/** Fits pending-node detail to at most a quarter of the terminal, with a maximum of five nodes. */
function pendingLines(nodes: readonly string[]): string {
  if (nodes.length === 0) {
    return '';
  }
  const limit = Math.max(1, Math.min(5, Math.floor((process.stdout.rows || 24) / 4)));
  const lines = nodes
    .slice(0, limit)
    .map((node) => `    ${statusLine(node, process.stdout.columns || 100)}`);
  if (nodes.length > limit) {
    lines.push(`    … ${nodes.length - limit} more pending nodes`);
  }
  return `\n  Pending:\n${lines.join('\n')}`;
}

/** Names up to five failing targets, ordered by the number of failed states. */
export function failureSummary(
  frames: FrameTestReport,
  workflows: WorkflowTestReport,
  guides: FrameTestReport,
): string[] {
  const targets = [
    ...frames.outcomes.filter(frameOutcomeFailed).map((o) => `Frame ${o.target}`),
    ...workflows.outcomes
      .filter((o) => !o.ok && o.skipped === undefined)
      .map((o) => `Workflow ${o.ref}`),
    ...[...workflows.loadErrors.keys()].map((path) => `Workflow file ${path}`),
    ...guides.outcomes.filter(frameOutcomeFailed).map((o) => `Guide ${o.target}`),
  ];
  const groups = [...Map.groupBy(targets, (target) => target)].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
  return [
    ...groups.slice(0, 5).map(([target, failures]) => `${target} (${failures.length} failed)`),
    ...(groups.length > 5
      ? [`… ${groups.length - 5} more failing targets; see errors above.`]
      : []),
  ];
}
