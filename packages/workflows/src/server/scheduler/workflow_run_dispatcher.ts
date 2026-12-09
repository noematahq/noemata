import { context, trace, type SpanContext } from '@opentelemetry/api';
import { workflowVersion } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import type {
  WorkflowInstanceLease,
  WorkflowRuntimeHost,
} from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { isAbortError, withAbort } from '@noemata/std/abort.ts';
import { ensureError } from '@noemata/std/error.ts';
import { groupBy } from '@noemata/std/group_by.ts';
import { createOperationBuffer, type OperationBuffer } from '@noemata/std/operation_buffer.ts';
import {
  METER_SCOPE_WORKFLOWS,
  withActiveSpan,
  withComponentContext,
  withWorkflowContext,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_SCHEDULER_ADMITTED,
  ATTR_NOEMATA_SCHEDULER_ELIGIBLE,
  ATTR_NOEMATA_SCHEDULER_INFLIGHT,
  ATTR_NOEMATA_SCHEDULER_LAUNCHED,
} from '@noemata/telemetry/semconv';
import type { Logger } from '@noemata/telemetry/logger';
import type { AlertRetireReason } from '@noemata/frames/shared/workflows/detection/alert_config.ts';
import { withoutAlertState } from '@noemata/frames/shared/workflows/detection/alert_retirement.ts';
import { ALERT_STATE_KEY } from '@noemata/frames/shared/workflows/detection/alert_state.ts';
import { executeAdmittedWorkflow } from '../executor/execute_admitted_workflow.ts';
import { retireWorkflowAlerts } from '../executor/retire_workflow_alerts.ts';
import type { WorkflowExecutorPool } from '../executor/workflow_executor_pool.ts';
import { workflowRefFileId } from '../workflow_ref_file_id.ts';
import {
  workflowStoreValue,
  type WorkflowCommit,
  type WorkflowPosition,
  type WorkflowSavedState,
  type WorkflowStore,
} from '../store/workflow_store.ts';
import { occurrenceDue } from './schedule_math.ts';
import { schedulerMetrics } from './scheduler_telemetry.ts';
import type { SchedulableWorkflow } from './workflow_scheduler.ts';

export { DEFAULT_MAX_CONCURRENT_RUNS } from '../executor/workflow_executor_pool.ts';

/** A due occurrence of a workflow, as a scheduler tick plans it. */
export interface PlannedOccurrence {
  workflow: SchedulableWorkflow;
  occurrence: Date;
  /** The workflow's schedule phase, from `schedulePhase`. */
  phaseMs: number;
  window: WorkflowRunWindow;
  position: WorkflowPosition;
  /** {@link scheduledRunId} of the workflow ref and occurrence. */
  runId: string;
  /** Epoch milliseconds when the occurrence becomes due. Pulls admit the earliest due first. */
  dueMs: number;
}

/** A planned occurrence with the lease of the instance that runs it. */
export interface DispatchCandidate extends PlannedOccurrence {
  /**
   * The lease of the instance of {@link workflow} on the host frame of its
   * file, which the scheduler took when it planned the occurrence. The
   * dispatcher releases it when it drops the candidate, or when the
   * candidate's run has ended and committed.
   */
  lease: WorkflowInstanceLease;
}

/**
 * A planned occurrence that a tick offers again while the candidate of an
 * earlier tick waits for capacity. The pending candidate of the same run ID
 * keeps its lease, so the tick takes none.
 */
export interface CarriedOccurrence extends PlannedOccurrence {
  lease: 'carried';
}

/**
 * Adds the run ID and due time to a planned occurrence. Callers may supply the
 * workflow's cached file ID to avoid recomputing it for each occurrence.
 */
export function plannedOccurrence(
  fields: Omit<PlannedOccurrence, 'runId' | 'dueMs'>,
  refFileId = workflowRefFileId(fields.workflow.ref),
): PlannedOccurrence {
  return {
    ...fields,
    runId: runIdOf(refFileId, fields.occurrence),
    dueMs: occurrenceDue(fields.occurrence, fields.phaseMs).getTime(),
  };
}

/** A planned occurrence of `fields` ({@link plannedOccurrence}) with its lease. */
export function dispatchCandidate(
  fields: Omit<DispatchCandidate, 'runId' | 'dueMs'>,
  refFileId = workflowRefFileId(fields.workflow.ref),
): DispatchCandidate {
  return { ...plannedOccurrence(fields, refFileId), lease: fields.lease };
}

/** Why and under which title a retirement closes one workflow's open alerts. */
export interface RetirementTarget {
  reason: AlertRetireReason;
  title: string;
}

export interface WorkflowRunDispatcherOptions {
  store: WorkflowStore;
  pool: WorkflowExecutorPool;
  /**
   * Leases an instance of the workflow that the runtime host builds from the
   * definition of a retirement for one run, without a host frame.
   */
  leaseBuilt: WorkflowRuntimeHost['leaseBuilt'];
  coordinator: Coordinator;
  logger: Logger;
  holder: string;
  capacity: number;
  /**
   * How long a finished run waits for other runs before committing its state
   * or releasing its lease. A run keeps its capacity slot until release
   * settles. Runs released in one window free their slots together, allowing
   * the next pull to admit their successors in one batch.
   */
  commitWindowMs: number;
  signal: AbortSignal;
  leaseTTLMs: number;
  heartbeatMs: number;
  /** Called when a run commits a continuation of the workflow `ref`, which the next tick offers. */
  onContinuation: (ref: string) => void;
}

function workflowLeaseKey(ref: string): string {
  return `wf-chain:${ref}`;
}
function runLeaseKey(runId: string): string {
  return `wf-run:${runId}`;
}
export function scheduledRunId(ref: string, occurrence: Date): string {
  return runIdOf(workflowRefFileId(ref), occurrence);
}
function runIdOf(refFileId: string, occurrence: Date): string {
  return `sched-${refFileId}-${occurrence.getTime()}`;
}
function retirementRunId(ref: string, at: Date): string {
  return `retire-${workflowRefFileId(ref)}-${at.getTime()}`;
}

/** Releases the instance lease of each of `candidates`, which the dispatcher drops. */
function releaseInstances(candidates: Iterable<DispatchCandidate>): void {
  for (const candidate of candidates) {
    candidate.lease[Symbol.dispose]();
  }
}

/** The saved state a run starts from after its workflow's version changed. */
const EMPTY_SAVED_STATE: WorkflowSavedState = {
  state: null,
  continuation: null,
  catchUpFrom: null,
};

interface HeldLease {
  releasing: boolean;
  key: string;
  seq: number;
  controller: AbortController;
}

interface HeldRun extends HeldLease {
  candidate: DispatchCandidate;
}

/** A candidate a pull may admit, with the admission sequence of its ref. */
interface RankedCandidate {
  candidate: DispatchCandidate;
  seq: number;
}

/**
 * Whether a candidate with admission sequence `seq` and due time `dueMs` is
 * admitted before `other`: the lower admission sequence first, then the
 * earlier due time.
 */
function ranksBefore(seq: number, dueMs: number, other: RankedCandidate): boolean {
  return seq < other.seq || (seq === other.seq && dueMs < other.candidate.dueMs);
}

/**
 * Inserts `candidate` with admission sequence `seq` into `top`, which keeps at
 * most `limit` items in rank order. A tie keeps the earlier insert first.
 */
function insertRanked(
  top: RankedCandidate[],
  candidate: DispatchCandidate,
  seq: number,
  limit: number,
): void {
  const last = top[limit - 1];
  if (last !== undefined && !ranksBefore(seq, candidate.dueMs, last)) {
    return;
  }
  let index = top.length;
  while (index > 0 && ranksBefore(seq, candidate.dueMs, top[index - 1]!)) {
    index -= 1;
  }
  top.splice(index, 0, { candidate, seq });
  if (top.length > limit) {
    top.pop();
  }
}

/** What one pull did, recorded on its `scheduler.pull` span. */
interface PullCounts {
  eligible: number;
  admitted: number;
  launched: number;
}

/** Admits due runs by ref priority, subject to capacity and lease ownership. */
export class WorkflowRunDispatcher {
  private readonly options: WorkflowRunDispatcherOptions;
  /** Offered candidates by workflow ref, each ref's earliest due first. */
  private pending = new Map<string, DispatchCandidate[]>();
  /** The candidates in {@link pending}. */
  private pendingCount = 0;
  /** Held runs by run ID. */
  private readonly active = new Map<string, HeldRun>();
  /** The number of {@link active} runs of each workflow ref. */
  private readonly activeRefs = new Map<string, number>();
  /** Reserved before lease acquisition so admission cannot overlap retirement. */
  private readonly retiring = new Set<string>();
  private readonly retirementLeases = new Map<string, HeldLease>();
  private readonly positions = new Map<string, WorkflowPosition>();
  private readonly lastAdmission = new Map<string, number>();
  /** Workflow refs whose failed admission attempts should sort after waiting candidates. */
  private readonly deferred = new Set<string>();
  private sequence = 0;
  private pulling: Promise<void> | null = null;
  private pullTimer: NodeJS.Timeout | null = null;
  /**
   * The `scheduler.tick` span of the latest offer. Every pull is its child, including a pull
   * that starts after the tick span ended. `null` until the first offer.
   */
  private tick: SpanContext | null = null;
  private readonly running = new Set<Promise<unknown>>();
  private readonly commits: OperationBuffer<WorkflowCommit, WorkflowPosition>;
  /** Releases runs that committed, or never ran; the runs of one commit batch release together. */
  private readonly releases: OperationBuffer<HeldRun, void>;
  /** Releases runs that finished without a commit, after the commit window. */
  private readonly uncommittedReleases: OperationBuffer<HeldRun, void>;
  private readonly heartbeat: NodeJS.Timeout;
  private renewing: Promise<void> | null = null;
  /** Set by {@link drain} and {@link dispose}: no further offer, admission or retirement starts. */
  private admissionClosed = false;
  private disposed = false;

  constructor(options: WorkflowRunDispatcherOptions) {
    this.options = options;
    if (!Number.isInteger(options.capacity) || options.capacity < 1) {
      throw new RangeError('Workflow capacity must be a positive integer');
    }
    this.commits = createOperationBuffer({
      flush: (writes) => options.store.commit(writes),
      windowMs: options.commitWindowMs,
    });
    const release = async (runs: HeldRun[]) => {
      await this.releaseNow(runs);
      return runs.map(() => ({ success: undefined }));
    };
    this.releases = createOperationBuffer({ flush: release });
    this.uncommittedReleases = createOperationBuffer({
      flush: release,
      windowMs: options.commitWindowMs,
    });
    this.heartbeat = setInterval(() => {
      this.renewing ??= this.renew().finally(() => {
        this.renewing = null;
      });
    }, options.heartbeatMs);
    this.heartbeat.unref();
    schedulerMetrics.capacity.record(options.capacity);
    this.recordState();
  }

  /** Runs in flight, pending occurrences and held leases as gauges; recorded at every state change. */
  private recordState(): void {
    schedulerMetrics.runsInflight.record(this.active.size);
    schedulerMetrics.runsPending.record(this.pendingCount);
    schedulerMetrics.leasesHeld.record(this.active.size + this.retirementLeases.size);
  }

  /**
   * The lease of the pending candidate of the run `runId` of the workflow
   * `ref`, or `null` when no candidate of the run waits for capacity. A tick
   * reads it to offer the occurrence again as a {@link CarriedOccurrence}.
   */
  pendingLease(ref: string, runId: string): WorkflowInstanceLease | null {
    return this.pending.get(ref)?.find((candidate) => candidate.runId === runId)?.lease ?? null;
  }

  /**
   * Replaces the pending occurrences with `offered` and admits those that
   * capacity allows. The dispatcher owns the instance lease of each
   * candidate from this call on, and releases the lease of each candidate it
   * drops. A carried occurrence takes the lease of the pending candidate of
   * its run ID. The dispatcher drops a carried occurrence whose candidate a
   * pull took after the tick read it: the run of that candidate holds the
   * lease, or the pull released it.
   */
  async offer(offered: readonly (DispatchCandidate | CarriedOccurrence)[]): Promise<void> {
    if (this.admissionClosed || this.options.signal.aborted) {
      for (const occurrence of offered) {
        if (occurrence.lease !== 'carried') {
          occurrence.lease[Symbol.dispose]();
        }
      }
      return;
    }
    const unique = new Map<string, DispatchCandidate>();
    for (const occurrence of offered) {
      let candidate: DispatchCandidate;
      if (occurrence.lease === 'carried') {
        const lease = this.pendingLease(occurrence.workflow.ref, occurrence.runId);
        if (lease === null) {
          continue;
        }
        candidate = { ...occurrence, lease };
      } else {
        candidate = occurrence;
      }
      if (this.active.has(candidate.runId)) {
        candidate.lease[Symbol.dispose]();
      } else {
        const duplicate = unique.get(candidate.runId);
        if (duplicate !== undefined && duplicate.lease !== candidate.lease) {
          duplicate.lease[Symbol.dispose]();
        }
        unique.set(candidate.runId, candidate);
      }
      const known = this.positions.get(candidate.workflow.ref);
      if (
        known === undefined ||
        (known.lastAttempted ?? '') < (candidate.position.lastAttempted ?? '')
      ) {
        this.positions.set(candidate.workflow.ref, candidate.position);
      }
    }
    const pending = groupBy(unique.values(), (candidate) => candidate.workflow.ref);
    for (const queued of pending.values()) {
      queued.sort((a, b) => a.dueMs - b.dueMs);
    }
    for (const queued of this.pending.values()) {
      for (const previous of queued) {
        // A carried occurrence holds the lease of the candidate it replaces.
        if (unique.get(previous.runId)?.lease !== previous.lease) {
          previous.lease[Symbol.dispose]();
        }
      }
    }
    this.pending = pending;
    this.pendingCount = unique.size;
    if (this.deferred.size > 0) {
      const refs = new Set(offered.map((occurrence) => occurrence.workflow.ref));
      for (const ref of this.deferred) {
        if (!refs.has(ref)) {
          this.deferred.delete(ref);
        }
      }
    }
    this.prune();
    this.tick = trace.getActiveSpan()?.spanContext() ?? null;
    await this.pull();
  }

  private pull(): Promise<void> {
    if (this.pulling !== null) {
      return this.pulling.then(() => this.pull());
    }
    this.pulling = this.admit()
      .catch((error) => {
        this.options.logger.warn(ensureError(error), 'Workflow admission failed');
      })
      .finally(() => {
        this.pulling = null;
      });
    return this.pulling;
  }

  private requestPull(): void {
    if (this.pullTimer !== null || this.admissionClosed || this.options.signal.aborted) {
      return;
    }
    this.pullTimer = setTimeout(() => {
      this.pullTimer = null;
      void this.pull();
    }, 0);
  }

  private admit(): Promise<void> {
    return withComponentContext('scheduler', () =>
      withActiveSpan(
        'scheduler.pull',
        {
          scope: METER_SCOPE_WORKFLOWS,
        },
        // A pull that runs after a run settles would otherwise join that run's trace.
        this.tick === null
          ? trace.deleteSpan(context.active())
          : trace.setSpanContext(context.active(), this.tick),
        async (span) => {
          span.setAttribute(ATTR_NOEMATA_SCHEDULER_INFLIGHT, this.active.size);
          const { eligible, admitted, launched } = await this.admitUnder();
          span.setAttributes({
            [ATTR_NOEMATA_SCHEDULER_ELIGIBLE]: eligible,
            [ATTR_NOEMATA_SCHEDULER_ADMITTED]: admitted,
            [ATTR_NOEMATA_SCHEDULER_LAUNCHED]: launched,
          });
          this.recordState();
        },
      ),
    );
  }

  /**
   * Returns how many candidates were eligible before capacity applied, how
   * many this pull reserved capacity for, and how many of those it launched.
   */
  private async admitUnder(): Promise<PullCounts> {
    if (this.admissionClosed || this.options.signal.aborted) {
      return { eligible: 0, admitted: 0, launched: 0 };
    }
    // Each ref offers its earliest due candidate; the free slots take the best ranked of those.
    const slots = this.options.capacity - this.active.size;
    const top: RankedCandidate[] = [];
    let eligible = 0;
    for (const [ref, queued] of this.pending) {
      const head = queued[0]!;
      if (
        this.retiring.has(ref) ||
        (head.workflow.resolved.source.stateful && this.activeRefs.has(ref))
      ) {
        continue;
      }
      eligible += 1;
      if (slots > 0) {
        insertRanked(top, head, this.lastAdmission.get(ref) ?? 0, slots);
      }
    }
    if (top.length === 0) {
      return { eligible, admitted: 0, launched: 0 };
    }
    const admittedAt = performance.now();
    const selected = top.map(({ candidate }) => candidate);
    for (const candidate of selected) {
      this.takePending(candidate.workflow.ref);
    }
    const keys = selected.map((candidate) =>
      candidate.workflow.resolved.source.stateful
        ? workflowLeaseKey(candidate.workflow.ref)
        : runLeaseKey(candidate.runId),
    );
    const launched = new Set<HeldRun>();
    try {
      return await this.admitSelected(selected, keys, eligible, admittedAt, launched);
    } finally {
      // A selected candidate that did not launch is dropped.
      const running = new Set(Array.from(launched, (run) => run.candidate));
      releaseInstances(selected.filter((candidate) => !running.has(candidate)));
    }
  }

  /**
   * Takes the coordinator lease of each of `selected` under its key in
   * `keys`, admits the held ones durably and launches them. Adds each run it
   * launches to `launched`.
   */
  private async admitSelected(
    selected: readonly DispatchCandidate[],
    keys: readonly string[],
    eligible: number,
    admittedAt: number,
    launched: Set<HeldRun>,
  ): Promise<PullCounts> {
    const { store, coordinator, holder, signal } = this.options;
    const leases = await coordinator.leaseMany(keys, holder, {
      ttlMs: this.options.leaseTTLMs,
      signal,
    });
    const held: HeldRun[] = [];
    for (const [index, candidate] of selected.entries()) {
      const key = keys[index]!;
      const lease = leases.get(key);
      if (lease === undefined || 'lost' in lease) {
        this.dropPending(candidate.workflow.ref);
        this.defer(candidate.workflow.ref);
        continue;
      }
      const run = {
        key,
        seq: lease.held.seq,
        candidate,
        controller: new AbortController(),
        releasing: false,
      };
      this.addActive(run);
      held.push(run);
    }
    try {
      const admissions = held.map(({ candidate }) => ({
        position: this.positions.get(candidate.workflow.ref) ?? candidate.position,
        occurrence: candidate.occurrence.toISOString(),
        version: workflowVersion(candidate.workflow.resolved.definition),
      }));
      // State reads and durable admission are independent; execution waits for both.
      // Load the old version's state so its firing alerts can be retired before
      // the new version starts with empty state.
      const prepared = await Promise.allSettled([
        store.admit(admissions),
        store.load(admissions.map(({ position }) => position)),
      ]);
      const [claimsResult, stateResult] = prepared;
      if (claimsResult.status === 'rejected') {
        throw claimsResult.reason;
      }
      if (stateResult.status === 'rejected') {
        throw stateResult.reason;
      }
      const claimed = claimsResult.value;
      const loaded = stateResult.value;
      held.forEach((run, index) => {
        const claim = claimed[index]!;
        const saved = loaded[index]!;
        if (
          'error' in claim ||
          'error' in saved ||
          signal.aborted ||
          run.controller.signal.aborted
        ) {
          this.positions.delete(run.candidate.workflow.ref);
          this.dropPending(run.candidate.workflow.ref);
          this.defer(run.candidate.workflow.ref);
          if ('error' in claim) {
            this.options.logger.debug(claim.error);
          }
          if ('error' in saved) {
            this.options.logger.debug(saved.error);
          }
          return;
        }
        const position = claim.success;
        this.positions.set(position.workflowRef, position);
        this.lastAdmission.set(position.workflowRef, ++this.sequence);
        this.deferred.delete(position.workflowRef);
        const admission = admissions[index]!;
        this.launch(
          run,
          position,
          saved.success,
          admission.position.version !== admission.version,
          admittedAt,
        );
        // A run counts as launched once its work exists. The release of a
        // run whose launch threw stays with this pull.
        launched.add(run);
      });
    } finally {
      const unused = held.filter((run) => !launched.has(run));
      for (const run of unused) {
        this.positions.delete(run.candidate.workflow.ref);
      }
      await this.release(unused);
    }
    // Retry when admission leaves capacity unused.
    if (launched.size > 0 || launched.size < selected.length) {
      this.requestPull();
    }
    return { eligible, admitted: selected.length, launched: launched.size };
  }

  /**
   * Retires firing alerts for disabled workflows and removes their alert state.
   * Returns the refs it settled. Refs with a held lease or failed state read or
   * write remain eligible for a later call.
   */
  retireDisabled(workflows: readonly SchedulableWorkflow[]): Promise<Set<string>> {
    const titles = new Map(
      workflows.map((workflow) => [workflow.ref, workflow.resolved.definition.title]),
    );
    return this.retire([...titles.keys()], (position) => ({
      reason: 'disabled',
      title: titles.get(position.workflowRef)!,
    }));
  }

  /** Retires matching workflows under renewed leases, then clears their alert state or all deleted state. */
  retire(
    refs: readonly string[],
    target: (position: WorkflowPosition) => RetirementTarget | null,
  ): Promise<Set<string>> {
    if (this.admissionClosed || this.options.signal.aborted) {
      return Promise.resolve(new Set());
    }
    const selected = [...new Set(refs)].filter((ref) => !this.retiring.has(ref));
    for (const ref of selected) {
      this.retiring.add(ref);
    }
    const work = this.retireUnder(selected, target).finally(() => {
      for (const ref of selected) {
        this.retiring.delete(ref);
        // A retirement commit records the position of a ref that may hold nothing else.
        this.forget(ref);
      }
      this.running.delete(work);
      this.recordState();
      this.requestPull();
    });
    this.running.add(work);
    return work;
  }

  private async retireUnder(
    refs: readonly string[],
    target: (position: WorkflowPosition) => RetirementTarget | null,
  ): Promise<Set<string>> {
    const { store, coordinator, holder, signal, logger } = this.options;
    const checked = new Set<string>();
    await this.settled();
    const idle = refs.filter((ref) => !this.activeRefs.has(ref));
    if (idle.length === 0 || this.admissionClosed || signal.aborted) {
      return checked;
    }
    const leases = await coordinator.leaseMany(
      idle.map((ref) => workflowLeaseKey(ref)),
      holder,
      { ttlMs: this.options.leaseTTLMs, signal },
    );
    const held = idle.filter((ref) => {
      const key = workflowLeaseKey(ref);
      const lease = leases.get(key);
      if (lease === undefined || 'lost' in lease) {
        return false;
      }
      const controller = new AbortController();
      if (this.disposed) {
        controller.abort();
      }
      this.retirementLeases.set(ref, {
        key,
        seq: lease.held.seq,
        controller,
        releasing: false,
      });
      return true;
    });
    this.recordState();
    try {
      const read = await store.read(held);
      const readable = held.flatMap((ref, index) => {
        const result = read[index]!;
        if ('error' in result) {
          logger.debug(result.error);
          return [];
        }
        const position = result.success;
        const retirement = target(position);
        if (retirement === null) {
          checked.add(ref);
          return [];
        }
        return [{ position, ...retirement }];
      });
      const loaded = await store.load(readable.map(({ position }) => position));
      await Promise.all(
        readable.map(async ({ position, reason, title }, index) => {
          const lease = this.retirementLeases.get(position.workflowRef)!;
          const runSignal = AbortSignal.any([signal, lease.controller.signal]);
          try {
            runSignal.throwIfAborted();
            const saved = workflowStoreValue(loaded[index]!);
            const alerting = saved.state !== null && ALERT_STATE_KEY in saved.state.entries;
            if (saved.state !== null && alerting) {
              const at = new Date();
              await retireWorkflowAlerts({
                pool: this.options.pool,
                leaseBuilt: this.options.leaseBuilt,
                runId: retirementRunId(position.workflowRef, at),
                workflowRef: position.workflowRef,
                title,
                state: saved.state,
                reason,
                at,
                logger,
                signal: runSignal,
              });
            }
            runSignal.throwIfAborted();
            const deleted = reason === 'deleted';
            if ((deleted ? saved.state !== null : alerting) || position.deleted !== null) {
              const committed = await this.commits.push({
                ...saved,
                position: { ...position, deleted: null },
                signal: runSignal,
                state: deleted || saved.state === null ? null : withoutAlertState(saved.state),
              });
              this.positions.set(position.workflowRef, committed);
            }
            checked.add(position.workflowRef);
          } catch (error) {
            logger.debug(ensureError(error));
          }
        }),
      );
    } finally {
      for (const ref of held) {
        this.retirementLeases.get(ref)!.releasing = true;
      }
      await this.renewing;
      await coordinator
        .releaseMany(
          held.map((ref) => workflowLeaseKey(ref)),
          holder,
          null,
        )
        .catch((error) => {
          logger.debug(ensureError(error));
        });
      for (const ref of held) {
        this.retirementLeases.get(ref)!.controller.abort();
        this.retirementLeases.delete(ref);
      }
    }
    return checked;
  }

  /** Removes the earliest due pending candidate of `ref`. */
  private takePending(ref: string): void {
    const queued = this.pending.get(ref)!;
    queued.shift();
    this.pendingCount -= 1;
    if (queued.length === 0) {
      this.pending.delete(ref);
    }
  }

  /** Removes every pending candidate of `ref`. */
  private dropPending(ref: string): void {
    const queued = this.pending.get(ref);
    if (queued !== undefined) {
      releaseInstances(queued);
      this.pendingCount -= queued.length;
      this.pending.delete(ref);
    }
    this.forget(ref);
  }

  /** Gives a workflow ref lower admission priority. */
  private defer(ref: string): void {
    this.lastAdmission.set(ref, ++this.sequence);
    this.deferred.add(ref);
  }

  /**
   * Starts an admitted run. When the version changed, `loaded` is the previous
   * version's state: the run starts from empty state, after the previous
   * version's open alerts are retired.
   */
  private launch(
    run: HeldRun,
    position: WorkflowPosition,
    loaded: WorkflowSavedState,
    versionChanged: boolean,
    admittedAt: number,
  ): void {
    const { signal } = this.options;
    this.lastAdmission.set(position.workflowRef, ++this.sequence);
    // The `scheduler.pull` span that admitted the run.
    const launchedBy = trace.getActiveSpan()?.spanContext() ?? null;
    const runSignal = AbortSignal.any([signal, run.controller.signal]);
    let committing = false;
    const work = withComponentContext('workflow', () =>
      withWorkflowContext(position.workflowRef, async () => {
        if (versionChanged && loaded.state !== null) {
          // The new version's records carry the occurrence time, so the
          // retirement records go 1 ms earlier and stay ordered before them.
          const at = new Date(run.candidate.occurrence.getTime() - 1);
          await retireWorkflowAlerts({
            pool: this.options.pool,
            leaseBuilt: this.options.leaseBuilt,
            runId: retirementRunId(position.workflowRef, at),
            workflowRef: position.workflowRef,
            title: run.candidate.workflow.resolved.definition.title,
            state: loaded.state,
            reason: 'version',
            at,
            logger: this.options.logger,
            signal: runSignal,
          });
        }
        return executeAdmittedWorkflow({
          admittedAt,
          runId: run.candidate.runId,
          phaseMs: run.candidate.phaseMs,
          position,
          saved: versionChanged ? EMPTY_SAVED_STATE : loaded,
          instance: run.candidate.lease.instance,
          window: run.candidate.window,
          pool: this.options.pool,
          launchedBy,
          signal: runSignal,
          commit: async (write) => {
            signal.throwIfAborted();
            run.controller.signal.throwIfAborted();
            committing = true;
            const committed = await this.commits.push(write);
            this.positions.set(position.workflowRef, committed);
            if (committed.continuing) {
              this.options.onContinuation(position.workflowRef);
            }
            return committed;
          },
        });
      }),
    )
      .then(() => {})
      .catch((error) => {
        this.options.logger.warn(ensureError(error), 'Workflow execution failed');
      })
      .finally(async () => {
        run.candidate.lease[Symbol.dispose]();
        await this.release([run], committing ? this.releases : this.uncommittedReleases);
        this.running.delete(work);
        this.recordState();
        this.requestPull();
      });
    this.running.add(work);
  }

  private async release(runs: readonly HeldRun[], buffer = this.releases): Promise<void> {
    if (runs.length === 0) {
      return;
    }
    for (const run of runs) {
      run.releasing = true;
    }
    await Promise.all(runs.map((run) => buffer.push(run)));
  }

  private async releaseNow(runs: readonly HeldRun[]): Promise<void> {
    await this.renewing;
    // Keep capacity reserved until release settles, preventing a release of a reacquired tenure.
    await this.options.coordinator
      .releaseMany(
        runs.map((run) => run.key),
        this.options.holder,
        null,
      )
      .catch((error) => {
        this.options.logger.debug(ensureError(error));
      });
    for (const run of runs) {
      run.controller.abort();
      this.removeActive(run);
    }
  }

  /** Holds `run` under its run ID, counting its ref when the ID was not held yet. */
  private addActive(run: HeldRun): void {
    const { runId, workflow } = run.candidate;
    if (!this.active.has(runId)) {
      this.activeRefs.set(workflow.ref, (this.activeRefs.get(workflow.ref) ?? 0) + 1);
    }
    this.active.set(runId, run);
  }

  /** Drops the run held under the ID of `run`, uncounting its ref. */
  private removeActive(run: HeldRun): void {
    const { runId, workflow } = run.candidate;
    if (!this.active.delete(runId)) {
      return;
    }
    const count = this.activeRefs.get(workflow.ref)! - 1;
    if (count === 0) {
      this.activeRefs.delete(workflow.ref);
      this.forget(workflow.ref);
    } else {
      this.activeRefs.set(workflow.ref, count);
    }
  }

  private renew(): Promise<void> {
    return withComponentContext('scheduler', () =>
      withActiveSpan('scheduler.renew', { scope: METER_SCOPE_WORKFLOWS }, () => this.renewUnder()),
    );
  }

  private async renewUnder(): Promise<void> {
    if (this.options.signal.aborted) {
      return;
    }
    const runs = [...this.active.values(), ...this.retirementLeases.values()].filter(
      (run) => !run.releasing,
    );
    if (runs.length === 0) {
      return;
    }
    try {
      const renewed = await this.options.coordinator.leaseMany(
        runs.map((run) => run.key),
        this.options.holder,
        { ttlMs: this.options.leaseTTLMs, signal: this.options.signal },
      );
      for (const run of runs) {
        const lease = renewed.get(run.key);
        if (lease === undefined || 'lost' in lease || lease.held.seq !== run.seq) {
          run.controller.abort();
        }
      }
    } catch (error) {
      for (const run of runs) {
        run.controller.abort();
      }
      this.options.logger.warn(ensureError(error), 'Workflow lease renewal failed');
    }
  }

  /**
   * Forgets the position and admission sequence of every ref no pending
   * candidate or held run holds. A deferred ref keeps its sequence.
   */
  private prune(): void {
    this.recordState();
    for (const ref of this.positions.keys()) {
      this.forget(ref);
    }
    for (const ref of this.lastAdmission.keys()) {
      this.forget(ref);
    }
  }

  /**
   * Forgets the position and admission sequence of `ref` once no pending
   * candidate or held run holds it. A deferred ref keeps its sequence. Called
   * where a ref's last candidate or run goes, so a settled run costs no scan.
   */
  private forget(ref: string): void {
    if (this.pending.has(ref) || this.activeRefs.has(ref)) {
      return;
    }
    this.positions.delete(ref);
    if (!this.deferred.has(ref)) {
      this.lastAdmission.delete(ref);
    }
  }

  async settled(): Promise<void> {
    while (this.pulling !== null || this.pullTimer !== null) {
      if (this.pulling !== null) {
        await this.pulling;
      } else {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  async idle(): Promise<void> {
    for (;;) {
      await this.settled();
      if (this.running.size === 0) {
        return;
      }
      await Promise.allSettled([...this.running]);
    }
  }

  /**
   * Stops admission and retirements, drops pending occurrences, and waits for
   * in-flight runs and retirements to settle until `deadline` aborts. Settled
   * runs have committed their state. The heartbeat renews leases until
   * {@link dispose} aborts the remaining runs.
   */
  async drain(deadline: AbortSignal): Promise<void> {
    this.stopAdmitting();
    this.recordState();
    try {
      await withAbort(this.idle(), deadline);
    } catch (error) {
      if (!isAbortError(error)) {
        throw error;
      }
    }
  }

  /** Closes admission, cancels a requested pull and drops the pending occurrences. */
  private stopAdmitting(): void {
    this.admissionClosed = true;
    if (this.pullTimer !== null) {
      clearTimeout(this.pullTimer);
      this.pullTimer = null;
    }
    for (const queued of this.pending.values()) {
      releaseInstances(queued);
    }
    this.pending.clear();
    this.pendingCount = 0;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.stopAdmitting();
    clearInterval(this.heartbeat);
    for (const run of [...this.active.values(), ...this.retirementLeases.values()]) {
      run.controller.abort();
    }
    await this.idle();
    await this.renewing;
    await this.release([...this.active.values()]);
    this.positions.clear();
    this.lastAdmission.clear();
    this.deferred.clear();
  }
}
