import type { PlanExecutionInput } from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { planId } from '@noemata/frames/shared/db/plan_id.ts';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { parseTimeInterval } from '@noemata/std/resolution.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';

/** The `resource/analyze` inputs for the plan of one query. */
export interface QueryAnalysisRequest {
  /** The plan ID. */
  plan: string;
  /** The body of the plan's demand record (`RunQuery.demand`). */
  demand: string;
  /** The query's execution row. */
  execution: PlanExecutionInput;
  /** The end of the query's window in epoch milliseconds; `null` for a query without a window. */
  referenceTime: number | null;
}

/**
 * The `resource/analyze` inputs for `query`: `{ request }`, or `{ missing }`
 * naming the input the query lacks. A query without `planKey` has no plan,
 * and a query without `demand` has no demand record in the capture.
 */
export function queryAnalysisRequest(
  query: RunQuery,
): { request: QueryAnalysisRequest } | { missing: 'plan' | 'demand' } {
  if (query.planKey === undefined) {
    return { missing: 'plan' };
  }
  if (query.demand === undefined) {
    return { missing: 'demand' };
  }
  const plan = planId(query.planKey);
  return {
    request: {
      plan,
      demand: query.demand,
      execution: queryExecutionRow(query, plan),
      referenceTime: query.context?.timerangeEnd ?? null,
    },
  };
}

/**
 * Returns one execution row for `plan` and `query`. The row uses the query
 * context for bucket width and window length, and the query's frame ID when
 * present. Read rows, bytes, and server time use span measurements, defaulting
 * to `0` when a measurement is absent.
 */
export function queryExecutionRow(query: RunQuery, plan: string): PlanExecutionInput {
  const context = query.context;
  const interval =
    context?.interval === undefined ? undefined : parseTimeInterval(context.interval);
  const start = context?.timerangeStart;
  const end = context?.timerangeEnd;
  return {
    plan,
    bucket_seconds: interval === undefined ? 0 : Math.floor(intervalToMs(interval) / 1000),
    window_seconds:
      start === undefined || end === undefined ? 0 : Math.max(Math.floor((end - start) / 1000), 0),
    ...(query.frameId !== undefined && query.frameId !== '' && { frame_id: query.frameId }),
    count: 1,
    read_rows: query.scannedRows ?? 0,
    read_bytes: query.scannedBytes ?? 0,
    server_ms: query.serverElapsedMs ?? 0,
  };
}
