import * as clack from '@clack/prompts';
import { ATTR_NOEMATA_RUN_ID } from '@noemata/telemetry/semconv';
import { errorLines, previewLines, summaryLines, treeLines } from './report_lines.ts';
import type { RunReport } from './run_report.ts';

export interface ReportRunOptions {
  /** `--json`: stdout carries the report and nothing else. */
  json: boolean;
  /** Absent when the run aborted before rendering (static validation failed). */
  report: RunReport | null;
  /** Where the JSON report was written, when it was. */
  reportPath?: string;
  /** Static errors that gated the render. */
  staticErrors?: string[];
  /**
   * The flag that supplied the page, when one did. Static errors are keyed to
   * the page's `.overrides` path, where the override is injected, so the report
   * says which flag they came from.
   */
  overrideFlag?: string;
  /** Advisory static diagnostics; never gate. */
  warnings?: string[];
}

/**
 * Emit the run's outcome. Under `--json` the report is the only thing on
 * stdout, so it stays machine-parseable; otherwise a clack report renders the
 * errors, the per-block query tree, and the two handles for digging further —
 * the JSON report on disk and the run id the telemetry is tagged with.
 */
export function reportRun(options: ReportRunOptions): void {
  const { json, report, reportPath, staticErrors = [], warnings = [], overrideFlag } = options;

  if (json) {
    process.stdout.write(`${JSON.stringify(report ?? { ok: false, staticErrors }, null, 2)}\n`);
    return;
  }

  for (const warning of warnings) {
    clack.log.warn(warning);
  }

  if (!report) {
    for (const error of staticErrors) {
      clack.log.error(error);
    }
    clack.outro(
      overrideFlag
        ? `Static validation failed — not rendered. The errors are in the page passed to ${overrideFlag}.`
        : 'Static validation failed — not rendered.',
    );
    return;
  }

  if (!report.telemetryRecording) {
    // Loud, because everything below it is silence rather than absence: the
    // per-query costs and the rejected-query check both read the capture, so a
    // clean-looking run here has simply not been checked.
    clack.log.warn(
      'Query telemetry is off (`telemetry.enabled: false`), so nothing was recorded.\n' +
        'Query timings and rejected queries are NOT reported below — a clean run here means unchecked, not verified.',
    );
  }

  clack.log.message(summaryLines(report).join('\n'));

  const failures = errorLines(report);
  for (const failure of failures) {
    clack.log.error(failure);
  }

  if (report.preview) {
    clack.log.message(previewLines(report.preview).join('\n'));
  }

  const tree = treeLines(report.telemetry.inspectables);
  if (tree.length > 0) {
    clack.log.message(tree.join('\n'));
  }

  const handles = [`run id  ${report.runId}`];
  if (reportPath) {
    handles.push(`report  ${reportPath}`);
  }
  handles.push(
    `trace   SELECT * FROM otel_traces WHERE SpanAttributes['${ATTR_NOEMATA_RUN_ID}'] = '${report.runId}'`,
  );
  clack.log.message(handles.join('\n'));

  clack.outro(
    report.ok
      ? 'Rendered with no runtime errors.'
      : `Found ${failures.length} runtime issue${failures.length === 1 ? '' : 's'}.`,
  );
}
