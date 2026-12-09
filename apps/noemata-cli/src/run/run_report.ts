import type { FrameRunTelemetry } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  flattenInspectables,
  querySourceLabel,
} from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import {
  summarizeFrameRun,
  type FrameRunSummary,
} from '@noemata/frames/shared/debug/summarize_frame_run.ts';
import type { FrameRouteParams } from '@noemata/frames/shared/db/frame_route_params.ts';
import type { ViewTableIssue } from '@noemata/frames/shared/runner/check_view_tables.ts';
import type { RunFrameResult } from '@noemata/frames/shared/runner/run_frame.ts';
import type { RenderTimerange } from '@noemata/frames/shared/runner/build_render_state.ts';
import { describeError } from '@noemata/std/error.ts';
import type { TablePreview } from './table_preview.ts';

/** A runtime error attributed to where it was authored. */
interface RunReportError {
  message: string;
  /** JSON pointer into the source document, when resolvable. */
  pointer?: string;
  /** Readable id of the node that errored (declared-id alias + positional remainder). */
  readablePath?: string;
}

/**
 * The window the run rendered at. `requested` is what `--window` asked for;
 * `effective` is what the queries actually ran at, which is the route's
 * inherited `settings.default_timerange` whenever nothing was requested.
 */
interface RunReportWindow {
  requested: RenderTimerange | null;
  effective: { start: number; end: number } | null;
}

/**
 * A query the backend rejected.
 *
 * Reported separately from {@link RunReportError} because the engine's error
 * boundary never sees these: a consumer is free to catch a failed query and
 * degrade (schema lookups behind filter affordances do exactly that), which
 * leaves the frame rendering cleanly over a query that did not run. That is
 * precisely the kind of silent failure this command exists to surface.
 */
interface RunReportFailedQuery {
  /** Span id, matching the query's `id` in {@link RunReport.telemetry}. */
  id: string;
  /** Readable id of the block the query ran under. */
  owner: string;
  /** First line of the query's most readable SQL. */
  label: string;
  /** The backend's message, when an error was correlated to the query. */
  message?: string;
}

/**
 * The full result of one `noemata run`: what failed, what it cost, and the
 * telemetry tree behind both. Written to disk on every run and emitted on
 * stdout under `--json`, so it is the command's machine-readable contract —
 * the human report is rendered from this same object.
 */
export interface RunReport {
  /** Stamped on every span and log record the run emitted, as `noemata.run.id`. */
  runId: string;
  /** True when the frame settled with no runtime errors. */
  ok: boolean;
  routeId: string;
  /** Workspace path of the document that was rendered. */
  path: string;
  params: FrameRouteParams;
  window: RunReportWindow;
  /** Whether the render reached a fixpoint within its timeout. */
  settled: boolean;
  /** Epoch milliseconds the render started at. */
  startedAt: number;
  /** Wall clock around the render, in milliseconds. */
  durationMs: number;
  errors: RunReportError[];
  /** Queries the backend rejected, even where the frame recovered from them. */
  failedQueries: RunReportFailedQuery[];
  /** View tables whose columns the backend could not resolve. */
  viewIssues: ViewTableIssue[];
  /** Still-suspended nodes when the render did not settle. */
  pendingNodes: string[];
  /**
   * Whether query telemetry was being recorded. When false, `stats`,
   * `failedQueries` and `telemetry` are empty because nothing was retained —
   * so this run says nothing about query cost or rejected queries.
   */
  telemetryRecording: boolean;
  stats: FrameRunSummary;
  /**
   * The rows the render's table displayed, when it produced one — what `--sql`
   * and `--expr` are usually run to see.
   */
  preview: TablePreview | null;
  /** Queries and errors joined onto the frame's inspectable tree. */
  telemetry: FrameRunTelemetry;
}

export interface BuildRunReportOptions {
  runId: string;
  routeId: string;
  documentPath: string;
  params: FrameRouteParams;
  requestedWindow: RenderTimerange | undefined;
  viewIssues: ViewTableIssue[];
  startedAt: number;
  durationMs: number;
  result: RunFrameResult;
  preview: TablePreview | null;
}

export function buildRunReport(options: BuildRunReportOptions): RunReport {
  const {
    runId,
    routeId,
    documentPath,
    params,
    requestedWindow,
    viewIssues,
    startedAt,
    durationMs,
    result,
    preview,
  } = options;

  const errors: RunReportError[] = result.errors.map((error) => ({
    message: error.message,
    ...(error.pointer !== null ? { pointer: error.pointer } : {}),
    readablePath: error.readablePath,
  }));
  // The engine's error boundary is authoritative. A captured unhandled error
  // usually duplicates one it already recorded (the multicast query pipeline
  // double-reports), so surface unhandled errors only when the engine caught
  // nothing — a genuine escape that would otherwise be lost.
  if (errors.length === 0) {
    errors.push(...result.unhandledErrors.map((error) => ({ message: describeError(error) })));
  }

  const stats = summarizeFrameRun(result.telemetry);
  const failedQueries = collectFailedQueries(result.telemetry);

  return {
    runId,
    ok:
      result.settled &&
      errors.length === 0 &&
      failedQueries.length === 0 &&
      viewIssues.length === 0,
    routeId,
    path: documentPath,
    params,
    window: {
      requested: requestedWindow ?? null,
      effective: stats.timerange ?? null,
    },
    settled: result.settled,
    startedAt,
    durationMs,
    errors,
    failedQueries,
    viewIssues,
    pendingNodes: result.pendingNodes,
    telemetryRecording: result.telemetryRecording,
    stats,
    preview,
    telemetry: result.telemetry,
  };
}

/**
 * Every query the backend rejected, paired with the error correlated to it.
 *
 * `cancelled` is deliberately not a failure: a superseded or unsubscribed query
 * is ordinary control flow, not a defect.
 */
function collectFailedQueries(telemetry: FrameRunTelemetry): RunReportFailedQuery[] {
  return flattenInspectables(telemetry.inspectables).flatMap((node) =>
    node.queries
      .filter((query) => query.status === 'error')
      .map((query) => {
        const error = node.errors.find((candidate) => candidate.queryIds.includes(query.id));
        return {
          id: query.id,
          owner: node.id,
          label: querySourceLabel(query),
          ...(error ? { message: error.message } : {}),
        };
      }),
  );
}
