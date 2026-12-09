import { DURATION_PATTERN, parseDuration, type Duration } from '@noemata/std/duration.ts';
import { ts } from '@noemata/tinyschema';

/**
 * The workflows a scheduler runs, by the locality of their effective definition:
 * - `non_local`: shared definitions with shared overrides, from the published revision.
 * - `local`: definitions with a local source or override, from the draft of the database instance identity.
 * - `all`: both, with separate refs and state.
 */
export type WorkflowSelection = 'local' | 'non_local' | 'all';

/**
 * Workflow scheduling and state retention. File payloads expire through
 * database TTLs or the scheduler's local disk sweep. History is telemetry.
 */
export interface WorkflowsConfig {
  /**
   * Whether this server runs its workflow scheduler. The default is `false`.
   * `noemata compose up --edit` sets it to `false` for its run.
   */
  enabled?: boolean;
  /**
   * The workflows the scheduler runs. Defaults to `all` under `fs.local`, to
   * `local` under `fs.remote` with `disk: true`, and to `non_local` otherwise.
   * `fs.remote` rejects `all` and rejects `local` without `disk: true`.
   */
  selection?: WorkflowSelection;
  /**
   * Days legacy run files are retained. Default 30. Does not control telemetry history.
   */
  run_retention_days?: number;
  /**
   * Days state payloads and idle occurrence cursors are retained. Default 90.
   * Expired state starts empty; an expired cursor discards catch-up debt.
   */
  schedule_state_retention_days?: number;
  /**
   * Maximum admitted runs per server instance; further due occurrences wait.
   * Default 32. Database and worker budgets independently limit resource use;
   * this outer bound limits resident workflow state.
   */
  max_concurrent_runs?: number;
  /**
   * How long a completed run waits for other runs before the scheduler commits
   * their state and releases their leases together, as a duration such as
   * `25ms`. Waiting runs keep their `max_concurrent_runs` slots. The scheduler
   * leases and admits successors together when those slots are released.
   * `none` batches only runs that finish in the same event-loop turn. The
   * default is `25ms`.
   */
  commit_window?: Duration | 'none';
  /** Opt-in public HTTPS destinations and optional loopback access. */
  http?: {
    allowed_hosts: string[];
    /** Allow HTTP/HTTPS to localhost and loopback literals on any port. Default false. */
    allow_localhost?: boolean;
  };
  /** Non-blocking workflow telemetry admission; limits include active and queued batches. */
  delivery?: {
    max_pending_batches?: number;
    max_pending_bytes?: number;
    overflow?: 'drop_newest' | 'drop_oldest';
  };
}

/** The default `workflows.commit_window`. */
const DEFAULT_WORKFLOW_COMMIT_WINDOW: Duration = '25ms';

/** `workflows.commit_window` in milliseconds, with the default applied. */
export function workflowCommitWindowMs(config: WorkflowsConfig): number {
  const window = config.commit_window ?? DEFAULT_WORKFLOW_COMMIT_WINDOW;
  return window === 'none' ? 0 : parseDuration(window);
}

export const workflowsConfigSchema = ts.exact<WorkflowsConfig>()(
  ts.def(
    'WorkflowsConfig',
    ts.object({
      enabled: ts.boolean(),
      selection: ts.string({ enum: ts.enum('local', 'non_local', 'all') }),
      run_retention_days: ts.number({ minimum: 1 }),
      schedule_state_retention_days: ts.number({ minimum: 1 }),
      max_concurrent_runs: ts.number({ minimum: 1 }),
      commit_window: ts.oneOf([ts.string({ pattern: DURATION_PATTERN }), ts.string('none')]),
      http: ts.object(
        {
          allowed_hosts: ts.array(ts.string()),
          allow_localhost: ts.boolean(),
        },
        { required: ['allowed_hosts'] },
      ),
      delivery: ts.object({
        max_pending_batches: ts.number({ minimum: 1, multipleOf: 1 }),
        max_pending_bytes: ts.number({ minimum: 1, multipleOf: 1 }),
        overflow: ts.string({ enum: ts.enum('drop_newest', 'drop_oldest') }),
      }),
    }),
  ),
);
