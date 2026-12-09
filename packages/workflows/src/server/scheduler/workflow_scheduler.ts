import type { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import type {
  WorkflowInstanceLease,
  WorkflowRuntimeHost,
} from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { WorkflowNodeRetiredError } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host_errors.ts';
import { coalesceByKey } from '@noemata/std/coalesce_by_key.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { METER_SCOPE_WORKFLOWS, withActiveSpan, withComponentContext } from '@noemata/telemetry';
import {
  ATTR_NOEMATA_SCHEDULER_CANDIDATES,
  ATTR_NOEMATA_SCHEDULER_TICK_OUTCOME,
  ATTR_NOEMATA_SCHEDULER_WORKFLOWS,
} from '@noemata/telemetry/semconv';
import type { WorkflowExecutorPool } from '../executor/workflow_executor_pool.ts';
import type { WorkflowStore, WorkflowPosition } from '../store/workflow_store.ts';
import { workflowRefFileId } from '../workflow_ref_file_id.ts';
import { schedulerMetrics } from './scheduler_telemetry.ts';
import { RecoverySpread } from './recovery_spread.ts';
import {
  dueOccurrences,
  nextOccurrence,
  occurrenceDue,
  occurrenceWindow,
  schedulePhase,
} from './schedule_math.ts';
import { WorkflowSourceUnavailableError } from './workflow_scheduler_errors.ts';
import {
  DEFAULT_MAX_CONCURRENT_RUNS,
  plannedOccurrence,
  WorkflowRunDispatcher,
  type CarriedOccurrence,
  type DispatchCandidate,
  type PlannedOccurrence,
} from './workflow_run_dispatcher.ts';

/** One schedulable workflow, as the source hands it to the scheduler. */
export interface SchedulableWorkflow {
  /** `<workspace path>#<name>` identifies occurrences and state. */
  ref: string;
  /** The defining file, for the validation gate. */
  path: string;
  resolved: WorkflowNode;
}

export interface WorkflowSourceListing {
  workflows: SchedulableWorkflow[];
  /**
   * The title of the deleted workflow a stored position belongs to, or `null`
   * when the position's workflow is not known to be deleted. Called only for
   * positions whose workflow is missing from `workflows`.
   */
  deleted(position: WorkflowPosition): string | null;
}

export interface WorkflowSchedulerSource {
  /**
   * Lists workflows to schedule. Other errors fail the tick. A
   * `WorkflowSourceUnavailableError` pauses scheduling: the tick starts no
   * runs, drops runs it has not started, and records the outcome `paused`.
   */
  listWorkflows(): Promise<WorkflowSourceListing>;
  /** Returns validation errors for the defining file, or an empty array when the source does not validate it. */
  validate(path: string): Promise<string[]>;
  /**
   * Leases the instance of `workflow` on the frame that hosts its file, or on
   * an instance of the empty view for a file with no frame at or above it
   * (`WorkflowRuntimeHost.lease`). The scheduler takes one lease per planned
   * occurrence that no pending candidate carries, and hands it to the
   * dispatcher. A throw is treated like a validation failure: the workflow
   * is skipped for the tick without advancing, so a fixed view re-plans under
   * catch-up. A `WorkflowNodeRetiredError` skips the workflow until the next
   * listing supplies its current definition.
   */
  lease(workflow: SchedulableWorkflow): WorkflowInstanceLease | Promise<WorkflowInstanceLease>;
  /**
   * Leases an instance of the workflow that the runtime host builds from the
   * definition of a retirement for one run, without a host frame.
   */
  leaseBuilt: WorkflowRuntimeHost['leaseBuilt'];
}

/** The lease methods of a {@link WorkflowSchedulerSource} that reads its instances from `host`. */
export function runtimeHostLeases(
  host: WorkflowRuntimeHost,
): Pick<WorkflowSchedulerSource, 'lease' | 'leaseBuilt'> {
  return {
    lease: (workflow) => host.lease(workflow.resolved, workflow.path),
    leaseBuilt: (definition, files) => host.leaseBuilt(definition, files),
  };
}

export interface WorkflowSchedulerOptions {
  source: WorkflowSchedulerSource;
  store: WorkflowStore;
  pool: WorkflowExecutorPool;
  coordinator: Coordinator;
  logger: Logger;
  /** This instance's identity in leases. Defaults to a random id. */
  holder?: string;
  pollIntervalMs?: number;
  /**
   * Maximum concurrent runs admitted by this instance, including yielded
   * initialization slices. This corresponds to `workflows.max_concurrent_runs`.
   * Further due occurrences wait for capacity or run on another instance with
   * available capacity. Defaults to {@link DEFAULT_MAX_CONCURRENT_RUNS}.
   */
  capacity?: number;
  /**
   * Milliseconds a completed run waits for other runs before its commit or
   * lease release. This corresponds to `workflows.commit_window`; `0` waits
   * for the next macrotask.
   */
  commitWindowMs: number;
  /**
   * Optional periodic maintenance (disk retention pruning, coordination
   * sweeps). It runs about hourly, outside the tick path, so slow sweeps do
   * not delay dispatch.
   * Receives the scheduler's lifetime, which `dispose` aborts.
   */
  housekeeping: ((signal: AbortSignal) => Promise<void>) | null;
  /**
   * Called by {@link WorkflowScheduler.dispose} after in-flight runs settle.
   * Flushes deliveries handed off by the runs, such as event exports. `null`
   * when nothing needs draining.
   */
  drain: (() => Promise<void>) | null;
  /** Injectable clock for tests. */
  now?: () => Date;
}

/** Validation shared by workflows from the same file during one tick. */
interface TickFiles {
  validate: (path: string) => Promise<string[]>;
}

/** What the scheduler keeps about one listed workflow between ticks. */
interface WorkflowPlanning {
  /** Schedule object used to compute the cached phase and due time. */
  schedule: ResolvedWorkflowSchedule;
  phaseMs: number;
  refFileId: string;
  /**
   * Maximum delay before rereading a position that had no due occurrence.
   * The delay ranges from one to two lease TTLs and is derived from the ref
   * to spread rereads across ticks.
   */
  rereadMs: number;
  /**
   * Epoch milliseconds before which ticks skip this workflow's position read
   * and planning. The time is the next occurrence's due time, capped at
   * {@link rereadMs} after the last read. A zero value requires a read on the
   * next tick. The cap lets the scheduler detect a continuation committed by
   * another instance after that instance's chain lease expires.
   */
  notBeforeMs: number;
}

const DEFAULT_POLL_MS = 5_000;
const LEASE_TTL_MS = 30_000;
const HEARTBEAT_MS = 10_000;
const HOUSEKEEPING_EVERY_TICKS = 720;
/** How often the scheduler retires the open alerts of deleted workflows: about once a minute. */
const DELETION_SWEEP_EVERY_TICKS = 12;

/**
 * Polls the workspace's scheduled workflows and plans due occurrences with
 * deterministic identities across instances ({@link dueOccurrences}). Each
 * workflow's phase ({@link schedulePhase}) defers its due time to a fixed
 * point within the interval. It
 * validates each definition, resolves its view, and offers due work to the
 * {@link WorkflowRunDispatcher}. The dispatcher applies this instance's
 * capacity and one lease per stateful workflow. A tick ends when dispatch
 * starts the admitted runs. Those runs execute independently, so a slow run
 * does not delay the next poll.
 *
 * When no occurrence is due, a tick records the next due time and skips that
 * workflow's position read and planning until then. The skip lasts no more
 * than two lease TTLs. A continuation committed by this instance clears the
 * cached time.
 *
 * A committed continuation is offered under the occurrence that yielded.
 * Failed or killed slices leave committed progress for the next occurrence.
 * Validation gates dispatch per the staged definition-state policy: an
 * invalid or disabled definition is skipped without advancing, so a fix
 * picks up under the schedule's catch-up policy.
 */
export class WorkflowScheduler {
  private readonly options: WorkflowSchedulerOptions;
  private readonly recovery = new RecoverySpread();
  private readonly controller = new AbortController();
  private readonly dispatcher: WorkflowRunDispatcher;
  /** Active ticks and housekeeping. */
  private readonly inflight = new Set<Promise<unknown>>();
  /** Ticks awaited by {@link idle}, excluding housekeeping. */
  private readonly passes = new Set<Promise<unknown>>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private housekeeping: Promise<void> | null = null;
  private ticks = 0;
  /**
   * Planning data for each listed scheduled workflow, retained across ticks
   * to skip position reads until its next occurrence may be due. Removed when
   * the listing no longer schedules the workflow.
   */
  private readonly planning = new Map<string, WorkflowPlanning>();
  /**
   * Refs with a continuation committed since the current tick began reading
   * positions. The read may predate the continuation, so the tick must not
   * cache a skip time for these refs. Cleared when a tick starts reading.
   */
  private readonly continued = new Set<string>();
  /**
   * Disabled workflows checked since they were last scheduled. A workflow is
   * removed when it becomes enabled again.
   */
  private readonly retiredDisabled = new Set<string>();
  private sweeping: Promise<void> | null = null;
  /** The last pause reason, or `null` after a successful listing. A new reason is logged. */
  private pausedBy: string | null = null;
  private disposed = false;

  constructor(options: WorkflowSchedulerOptions) {
    this.options = options;
    this.dispatcher = new WorkflowRunDispatcher({
      store: options.store,
      pool: options.pool,
      leaseBuilt: (definition, files) => options.source.leaseBuilt(definition, files),
      coordinator: options.coordinator,
      logger: options.logger,
      holder: options.holder ?? crypto.randomUUID(),
      capacity: options.capacity ?? DEFAULT_MAX_CONCURRENT_RUNS,
      commitWindowMs: options.commitWindowMs,
      signal: this.controller.signal,
      leaseTTLMs: LEASE_TTL_MS,
      heartbeatMs: HEARTBEAT_MS,
      onContinuation: (ref) => {
        this.continued.add(ref);
        const record = this.planning.get(ref);
        if (record !== undefined) {
          record.notBeforeMs = 0;
        }
      },
    });
  }

  /** Begin the scheduling poll loop. */
  start(): void {
    this.scheduleNextTick();
  }

  private scheduleNextTick(delayMs = this.options.pollIntervalMs ?? DEFAULT_POLL_MS): void {
    if (this.disposed) {
      return;
    }
    this.timer = setTimeout(() => {
      const startedAt = performance.now();
      void this.pass(
        this.tick().catch((error) => {
          this.options.logger.warn(ensureError(error), 'Workflow scheduler tick failed');
        }),
      ).finally(() =>
        this.scheduleNextTick(
          Math.max(
            0,
            (this.options.pollIntervalMs ?? DEFAULT_POLL_MS) - (performance.now() - startedAt),
          ),
        ),
      );
    }, delayMs);
    this.timer.unref?.();
  }

  /**
   * Plans occurrences, validates definitions, and offers due work. Resolves
   * when dispatch has started the admitted runs; those runs may still be
   * executing. Public so tests can drive time explicitly.
   */
  async tick(now = this.now()): Promise<void> {
    if (this.ticking || this.disposed) {
      schedulerMetrics.ticks.add(1, {
        [ATTR_NOEMATA_SCHEDULER_TICK_OUTCOME]: this.disposed ? 'disposed' : 'skipped',
      });
      return;
    }
    this.ticking = true;
    const startedAt = performance.now();
    let outcome = 'ok';
    try {
      await withComponentContext('scheduler', () =>
        withActiveSpan('scheduler.tick', { scope: METER_SCOPE_WORKFLOWS }, async (span) => {
          this.ticks += 1;
          if (this.ticks % HOUSEKEEPING_EVERY_TICKS === 1) {
            this.runHousekeeping();
          }
          const listing = await this.listWorkflows();
          if (listing === null) {
            outcome = 'paused';
            await this.dispatcher.offer([]);
            return;
          }
          const { workflows } = listing;
          const scheduled = workflows.filter(
            (workflow) =>
              workflow.resolved.definition.schedule !== false &&
              workflow.resolved.definition.enabled,
          );
          span.setAttribute(ATTR_NOEMATA_SCHEDULER_WORKFLOWS, scheduled.length);
          const listed = new Set(scheduled.map((workflow) => workflow.ref));
          for (const ref of this.planning.keys()) {
            if (!listed.has(ref)) {
              this.planning.delete(ref);
            }
          }
          this.recovery.retain(listed);
          const disabled = workflows.filter((workflow) => !listed.has(workflow.ref));
          const disabledRefs = new Set(disabled.map((workflow) => workflow.ref));
          for (const ref of this.retiredDisabled) {
            if (!disabledRefs.has(ref)) {
              this.retiredDisabled.delete(ref);
            }
          }
          const time = now.getTime();
          const planned = scheduled.filter((workflow) => {
            const record = this.planning.get(workflow.ref);
            return (
              record === undefined ||
              record.schedule !== workflow.resolved.definition.schedule ||
              time >= record.notBeforeMs
            );
          });
          this.continued.clear();
          // Every cursor in one round trip: interval cadences fall due together.
          const positions =
            planned.length === 0
              ? []
              : await this.options.store.read(planned.map((workflow) => workflow.ref));
          const { source } = this.options;
          const files: TickFiles = {
            validate: coalesceByKey((path) => source.validate(path)),
          };
          const candidates = (
            await Promise.all(
              planned.map((workflow, index) => {
                const read = positions[index]!;
                if ('error' in read) {
                  // One unreadable cursor skips its own schedule, never the tick.
                  this.options.logger.warn(
                    { ref: workflow.ref },
                    `Scheduling failed for ${workflow.ref}: ${read.error.message}`,
                  );
                  return [];
                }
                return this.plan(workflow, now, read.success, files);
              }),
            )
          ).flat();
          span.setAttribute(ATTR_NOEMATA_SCHEDULER_CANDIDATES, candidates.length);
          await this.dispatcher.offer(candidates);
          const unchecked = disabled.filter((workflow) => !this.retiredDisabled.has(workflow.ref));
          if (unchecked.length > 0) {
            for (const ref of await this.dispatcher.retireDisabled(unchecked)) {
              this.retiredDisabled.add(ref);
            }
          }
          if (this.ticks % DELETION_SWEEP_EVERY_TICKS === 1) {
            this.sweepDeleted(listing);
          }
        }),
      );
    } catch (error) {
      outcome = 'failed';
      throw error;
    } finally {
      this.ticking = false;
      schedulerMetrics.ticks.add(1, { [ATTR_NOEMATA_SCHEDULER_TICK_OUTCOME]: outcome });
      schedulerMetrics.tickDuration.record((performance.now() - startedAt) / 1000, {
        [ATTR_NOEMATA_SCHEDULER_TICK_OUTCOME]: outcome,
      });
    }
  }

  /**
   * Retires the open alerts of deleted workflows: stored positions whose
   * workflow is missing from `listing` and that the listing reports as
   * deleted. A sweep still running skips the next.
   */
  private sweepDeleted(listing: WorkflowSourceListing): void {
    if (this.sweeping !== null) {
      return;
    }
    const listed = new Set(listing.workflows.map((workflow) => workflow.ref));
    const target = (position: WorkflowPosition) => {
      const title = listed.has(position.workflowRef) ? null : listing.deleted(position);
      return title === null ? null : { reason: 'deleted' as const, title };
    };
    this.sweeping = this.pass(
      this.options.store
        .list()
        .then((positions) =>
          this.dispatcher.retire(
            positions.filter((position) => target(position) !== null).map((p) => p.workflowRef),
            target,
          ),
        )
        .then(() => {})
        .catch((error) => {
          this.options.logger.debug(ensureError(error));
        })
        .finally(() => {
          this.sweeping = null;
        }),
    );
  }

  /** Lists the source's workflows, or returns `null` while the source is unavailable. */
  private async listWorkflows(): Promise<WorkflowSourceListing | null> {
    try {
      const listing = await this.options.source.listWorkflows();
      this.pausedBy = null;
      return listing;
    } catch (error) {
      if (!WorkflowSourceUnavailableError.is(error)) {
        throw error;
      }
      if (this.pausedBy !== error.message) {
        this.pausedBy = error.message;
        this.options.logger.error(error, 'Workflow scheduling is paused');
      }
      return null;
    }
  }

  /**
   * Resolves once every tick started so far has
   * offered what it will, every run in flight has settled, and its writes
   * have landed. Housekeeping is not waited for.
   */
  async idle(): Promise<void> {
    for (;;) {
      await Promise.allSettled([...this.passes]);
      await this.dispatcher.idle();
      if (this.passes.size === 0) {
        return;
      }
    }
  }

  /** Housekeeping runs beside the tick, never inside it; a pass still running skips the next. */
  private runHousekeeping(): void {
    const { housekeeping, logger } = this.options;
    if (!housekeeping || this.housekeeping) {
      return;
    }
    this.housekeeping = this.track(
      withComponentContext('scheduler', () =>
        withActiveSpan('scheduler.housekeeping', { scope: METER_SCOPE_WORKFLOWS }, () =>
          housekeeping(this.controller.signal),
        ),
      )
        .catch((error) => {
          logger.debug(ensureError(error));
        })
        .finally(() => {
          this.housekeeping = null;
        }),
    );
  }

  /**
   * Returns the due occurrences for one workflow, or an empty array when none
   * are due or the definition is skipped. When none are due, records when the
   * workflow can next be due unless a continuation landed after the tick began
   * reading `position`.
   */
  private async plan(
    workflow: SchedulableWorkflow,
    now: Date,
    position: WorkflowPosition,
    files: TickFiles,
  ): Promise<(DispatchCandidate | CarriedOccurrence)[]> {
    const schedule = workflow.resolved.definition.schedule;
    if (schedule === false) {
      return [];
    }
    try {
      const record = this.planningOf(workflow.ref, schedule);
      const { phaseMs, refFileId } = record;
      const lastOccurrence =
        position.lastAttempted === null ? null : new Date(position.lastAttempted);
      const plan = dueOccurrences({ schedule, phaseMs, lastOccurrence, now });
      record.notBeforeMs =
        plan.run.length === 0 &&
        lastOccurrence !== null &&
        !position.continuing &&
        !this.continued.has(workflow.ref)
          ? Math.min(
              occurrenceDue(nextOccurrence(schedule, lastOccurrence), phaseMs).getTime(),
              now.getTime() + record.rereadMs,
            )
          : 0;
      // Offer a committed continuation under its original occurrence.
      const due =
        position.continuing && position.lastAttempted !== null
          ? [new Date(position.lastAttempted)]
          : this.recovery.select({
              ref: workflow.ref,
              due: plan.run,
              phaseMs,
              lastAttempted: position.lastAttempted,
              now,
              pollMs: this.options.pollIntervalMs ?? DEFAULT_POLL_MS,
            });
      if (due.length === 0) {
        return [];
      }
      const issues = await files.validate(workflow.path);
      if (issues.length > 0) {
        // Skipping does not advance the schedule; a fix is picked up by catch-up.
        this.options.logger.warn(
          { ref: workflow.ref },
          `Scheduled workflow skipped: ${workflow.path} is invalid (${issues[0]})`,
        );
        return [];
      }
      const occurrences = due.map((occurrence) =>
        plannedOccurrence(
          {
            workflow,
            occurrence,
            phaseMs,
            window: occurrenceWindow(schedule, occurrence),
            position,
          },
          refFileId,
        ),
      );
      return await this.leased(workflow, occurrences);
    } catch (error) {
      this.options.logger.warn(
        { ref: workflow.ref },
        `Scheduling failed for ${workflow.ref}: ${ensureError(error).message}`,
      );
      return [];
    }
  }

  /**
   * `occurrences` of `workflow`, each with the lease of its instance: one
   * lease per occurrence, which the dispatcher releases with its candidate.
   * An occurrence whose candidate of an earlier tick still waits for capacity
   * on the instance in service of the listed definition is carried: that
   * candidate keeps its lease. Returns an empty array, with every lease this
   * call took released, when a lease fails.
   */
  private async leased(
    workflow: SchedulableWorkflow,
    occurrences: readonly PlannedOccurrence[],
  ): Promise<(DispatchCandidate | CarriedOccurrence)[]> {
    const offered: (DispatchCandidate | CarriedOccurrence)[] = [];
    try {
      for (const occurrence of occurrences) {
        const pending = this.dispatcher.pendingLease(workflow.ref, occurrence.runId);
        if (
          pending !== null &&
          !pending.retired &&
          pending.instance.workflow === workflow.resolved
        ) {
          offered.push({ ...occurrence, lease: 'carried' });
          continue;
        }
        // A lease of an instance in service returns without a promise.
        const lease = this.options.source.lease(workflow);
        offered.push({ ...occurrence, lease: lease instanceof Promise ? await lease : lease });
      }
      return offered;
    } catch (error) {
      for (const occurrence of offered) {
        if (occurrence.lease !== 'carried') {
          occurrence.lease[Symbol.dispose]();
        }
      }
      if (WorkflowNodeRetiredError.is(error)) {
        // A store update replaced the definition after the listing. The next tick lists it.
        this.options.logger.debug(
          { ref: workflow.ref },
          `Scheduled workflow skipped: ${error.message}`,
        );
      } else {
        // A broken borrowed view gates like a validation failure: skipped
        // without advancing, so a fix re-plans under catch-up.
        this.options.logger.warn(
          { ref: workflow.ref },
          `Scheduled workflow skipped: view resolution failed (${ensureError(error).message})`,
        );
      }
      return [];
    }
  }

  private planningOf(ref: string, schedule: ResolvedWorkflowSchedule): WorkflowPlanning {
    const cached = this.planning.get(ref);
    if (cached?.schedule === schedule) {
      return cached;
    }
    const refFileId = workflowRefFileId(ref);
    const record = {
      schedule,
      phaseMs: schedulePhase(schedule, ref),
      refFileId,
      // 48 bits of the hash stay exact as a JavaScript number.
      rereadMs: LEASE_TTL_MS + (parseInt(refFileId.slice(0, 12), 16) % LEASE_TTL_MS),
      notBeforeMs: 0,
    };
    this.planning.set(ref, record);
    return record;
  }

  /**
   * Stops polling and admission, then waits until the runs in flight have
   * finished and committed or `deadline` aborts. Then disposes: runs still
   * executing are aborted, leases are released and hand-offs are drained.
   */
  async drain(deadline: AbortSignal): Promise<void> {
    this.stopPolling();
    await this.dispatcher.drain(deadline);
    await this.dispose();
  }

  private stopPolling(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Stops the loop, aborts the runs in flight, waits for them to settle, hands back the leases, then drains hand-offs. */
  async dispose(): Promise<void> {
    this.stopPolling();
    this.controller.abort();
    await Promise.allSettled([...this.inflight]);
    await this.dispatcher.dispose();
    await this.options.drain?.();
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.inflight.add(work);
    void work.finally(() => this.inflight.delete(work));
    return work;
  }

  private pass<T>(work: Promise<T>): Promise<T> {
    this.passes.add(work);
    void work.finally(() => this.passes.delete(work));
    return this.track(work);
  }
}
