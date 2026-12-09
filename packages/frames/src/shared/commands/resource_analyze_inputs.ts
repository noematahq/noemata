import type {
  PlanDemandInput,
  PlanExecutionInput,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { ViewLookupHost } from '../store/view_lookup_host.ts';
import type { ResourceAnalyzeInputs } from './resource_analyze_command.ts';

/** The frame whose view defines `plan_demands` and `statement_costs`. */
const STATEMENTS_FRAME = '@noemata/views/db_statements';

/** The current demand record of each plan. */
export const DEMANDS_SQL = 'SELECT Plan, LatestDemand AS Demand FROM plan_demands GROUP BY Plan';

/** Executed statement costs grouped by plan, bucket width, window length, page, and workflow. */
export const EXECUTIONS_SQL = `SELECT Plan, BucketSeconds, WindowSeconds, FrameId, WorkflowRef,
  StatementCount AS Executions, ReadRowsTotal AS ReadRows, ReadBytesTotal AS ReadBytes, ServerMsTotal AS ServerMs
FROM statement_costs
WHERE DeploymentName = _deployment_name
GROUP BY Plan, BucketSeconds, WindowSeconds, FrameId, WorkflowRef`;

/** Runs `sql` against the view of {@link STATEMENTS_FRAME} over `timerange`. */
export type AnalyzeQueryRunner = (
  sql: string,
  timerange: AbsoluteTimerange,
  signal: AbortSignal,
) => Promise<Record<string, unknown>[]>;

/**
 * Reads plan demand records and grouped statement costs from `plan_demands`
 * and `statement_costs` over the `windowMs` milliseconds before `now`.
 */
export async function fetchAnalyzeInputs(
  run: AnalyzeQueryRunner,
  windowMs: number,
  now: number,
  signal: AbortSignal,
): Promise<ResourceAnalyzeInputs> {
  const timerange = { start: now - windowMs, end: now };
  const [demandRows, executionRows] = await Promise.all([
    run(DEMANDS_SQL, timerange, signal),
    run(EXECUTIONS_SQL, timerange, signal),
  ]);
  const demands = demandRows.map((row): PlanDemandInput => ({
    plan: String(row.Plan),
    demand: String(row.Demand),
  }));
  const executions = executionRows.map((row): PlanExecutionInput => ({
    plan: String(row.Plan),
    bucket_seconds: Number(row.BucketSeconds),
    window_seconds: Number(row.WindowSeconds),
    ...(row.FrameId === '' ? {} : { frame_id: String(row.FrameId) }),
    ...(row.WorkflowRef === '' ? {} : { workflow: String(row.WorkflowRef) }),
    count: Number(row.Executions),
    read_rows: Number(row.ReadRows),
    read_bytes: Number(row.ReadBytes),
    server_ms: Number(row.ServerMs),
  }));
  return { demands, executions };
}

/**
 * Runs each query against the view of {@link STATEMENTS_FRAME} in `store`
 * using `engine`. Disposes the view instance after each query settles.
 */
export function engineQueryRunner(engine: DBEngine, store: FrameStore): AnalyzeQueryRunner {
  return async (sql, timerange, signal) => {
    using lookups = new ViewLookupHost(store);
    const instance = await lookups.discover(engine, () =>
      store.getRouteInvocation(STATEMENTS_FRAME, {}),
    );
    const compiled = engine.compiler.compile(
      instance,
      engine.queryDialect.parseOrThrow(q.uncached, sql),
      { timerange },
    );
    return engine.query<Record<string, unknown>>(
      renderCompiledQuery(compiled, engine.queryDialect),
      { kind: 'admin', signal },
    );
  };
}
