import { join } from 'node:path';
import { trace, type SpanContext } from '@opentelemetry/api';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import {
  ATTR_NOEMATA_SCHEDULER_CANDIDATES,
  ATTR_NOEMATA_SCHEDULER_WORKFLOWS,
} from '@noemata/telemetry/semconv';
import { encodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { FileWorkflowStore } from '../store/file_workflow_store.ts';
import { workflowStoreValue } from '../store/workflow_store.ts';
import {
  afterDue,
  captureSpans,
  schedulerTestContext,
  TEST_DEFINITION,
  TEST_NEXT,
  TEST_NOW,
  TEST_OCCURRENCE,
  TEST_PHASE_MS,
  TEST_REF,
  TEST_SCHEDULE,
  TEST_STATEFUL,
  testListing,
} from './scheduler_test_context.ts';
import { schedulePhase } from './schedule_math.ts';
import { scheduledRunId } from './workflow_run_dispatcher.ts';
import type { SchedulableWorkflow, WorkflowSchedulerSource } from './workflow_scheduler.ts';
import { WorkflowSourceUnavailableError } from './workflow_scheduler_errors.ts';

let context: Awaited<ReturnType<typeof schedulerTestContext>>;
beforeEach(async () => {
  context = await schedulerTestContext();
});
afterEach(async () => {
  await context.dispose();
});

/**
 * A source `lease` over the context's runtime host that records the ref of
 * each lease it grants in `taken` and counts the unreleased ones in `open`.
 * `grant` decides per call whether the lease is granted; a refused call
 * rejects with `invalid view`.
 */
function countedLeases(grant: (call: number) => boolean = () => true) {
  let calls = 0;
  const counts = { taken: [] as string[], open: 0 };
  const lease: WorkflowSchedulerSource['lease'] = async (workflow: SchedulableWorkflow) => {
    calls += 1;
    if (!grant(calls)) {
      throw new Error('invalid view');
    }
    const granted = await context.leases.lease(workflow);
    counts.taken.push(workflow.ref);
    counts.open += 1;
    let released = false;
    return {
      instance: granted.instance,
      get retired() {
        return granted.retired;
      },
      [Symbol.dispose]: () => {
        if (!released) {
          released = true;
          counts.open -= 1;
        }
        granted[Symbol.dispose]();
      },
    };
  };
  return { counts, lease };
}

it('executes one occurrence with its window and no persisted run files', async () => {
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  expect(
    context.requests.map(({ runId, trigger, window, completed, state }) => ({
      runId,
      trigger,
      window,
      completed,
      state,
    })),
  ).toEqual([
    {
      runId: scheduledRunId(TEST_REF, new Date('2026-09-14T10:00:00.000Z')),
      trigger: { schedule: { occurrence: '2026-09-14T10:00:00.000Z', phaseMs: TEST_PHASE_MS } },
      window: {
        from: '2026-09-14T09:55:00.000Z',
        to: '2026-09-14T10:00:00.000Z',
        interval_ms: 300000,
      },
      completed: [],
      state: null,
    },
  ]);
  expect((await context.wd.find({ patterns: ['**/*'] }, context.lifetime.signal)).items).toEqual(
    [],
  );
  expect([...(await context.coordinator.listValues('', null)).keys()]).toEqual([
    '@frames/.shared/workflows/test.workflows.json/rule/schedule.json',
  ]);
});

it('records the scheduled workflows and the due occurrences a tick offers', async () => {
  const spans = captureSpans();
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  spans.dispose();
  expect(spans.attributes('scheduler.tick')).toEqual([
    { [ATTR_NOEMATA_SCHEDULER_WORKFLOWS]: 1, [ATTR_NOEMATA_SCHEDULER_CANDIDATES]: 1 },
  ]);
});

it('starts each run as the root of its own trace, linked to a pull in the tick trace', async () => {
  const spans = captureSpans();
  let activeInRun: SpanContext | undefined;
  vi.spyOn(context.pool, 'execute').mockImplementation(async () => {
    activeInRun = trace.getActiveSpan()?.spanContext();
    return { workflowHash: 'test', completed: { outputs: [] } };
  });
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  spans.dispose();
  const [tick] = spans.finished('scheduler.tick');
  const [run] = spans.finished('workflow.run');
  expect(spans.finished('workflow.run')).toHaveLength(1);
  expect(run!.parentSpanContext).toBeUndefined();
  expect(run!.spanContext().traceId).not.toBe(tick!.spanContext().traceId);
  const [pull] = spans.finished('scheduler.pull');
  // Every pull is a child of the tick span.
  expect(
    spans.finished('scheduler.pull').map((span) => pickSpanIds(span.parentSpanContext!)),
  ).toEqual(spans.finished('scheduler.pull').map(() => pickSpanIds(tick!.spanContext())));
  expect(run!.links.map((link) => link.context)).toEqual([
    expect.objectContaining(pickSpanIds(pull!.spanContext())),
  ]);
  expect(tick!.links).toEqual([]);
  expect(activeInRun).toMatchObject(pickSpanIds(run!.spanContext()));
});

it('dispatches workflows with the same schedule at their own phases', async () => {
  const refs = ['a', 'b', 'c', 'd'].map((name) => `@frames/test.workflows.json#${name}`);
  context.workflows.splice(
    0,
    1,
    ...refs.map((ref) => ({
      ref,
      path: '@frames/test.workflows.json',
      resolved: WorkflowNode.of(
        TEST_DEFINITION,
        {
          ref: '@frames/test.workflows.json#test',
          contextDocuments: [],
        },
        TEST_NODE_HOST,
      ),
      contextDocuments: [],
    })),
  );
  const byPhase = refs
    .map((ref) => ({ ref, phaseMs: schedulePhase(TEST_SCHEDULE, ref) }))
    .sort((a, b) => a.phaseMs - b.phaseMs);
  const scheduler = context.create();
  for (const { phaseMs } of byPhase) {
    await scheduler.tick(new Date(TEST_OCCURRENCE.getTime() + phaseMs + 1000));
    await scheduler.idle();
  }
  context.requests.splice(0);
  const next = TEST_OCCURRENCE.getTime() + 300_000;
  const ticks = [];
  for (const { phaseMs } of byPhase) {
    await scheduler.tick(new Date(next + phaseMs + 1000));
    await scheduler.idle();
    ticks.push(
      context.requests.splice(0).map(({ workflowRef, trigger }) => ({ workflowRef, trigger })),
    );
  }
  expect(ticks).toEqual(
    byPhase.map(({ ref, phaseMs }) => [
      {
        workflowRef: ref,
        trigger: { schedule: { occurrence: new Date(next).toISOString(), phaseMs } },
      },
    ]),
  );
});

it('dispatches at the occurrence plus the phase, with the delay shifting only the window', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_DEFINITION,
      schedule: { ...TEST_SCHEDULE, delay: '1m' },
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  const scheduler = context.create();
  await scheduler.tick(afterDue(-1));
  await scheduler.idle();
  context.requests.splice(0);
  await scheduler.tick(new Date(TEST_NOW.getTime() - 2000));
  await scheduler.idle();
  expect(context.requests).toHaveLength(0);
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  expect(context.requests.map(({ trigger, window }) => ({ trigger, window }))).toEqual([
    {
      trigger: { schedule: { occurrence: '2026-09-14T10:00:00.000Z', phaseMs: TEST_PHASE_MS } },
      window: {
        from: '2026-09-14T09:54:00.000Z',
        to: '2026-09-14T09:59:00.000Z',
        interval_ms: 300000,
      },
    },
  ]);
});

it('dispatches at an authored fixed phase', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_DEFINITION,
      schedule: { ...TEST_SCHEDULE, phase: { fixed: '2m' } },
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  const scheduler = context.create();
  const at = (offsetMs: number) => new Date(TEST_OCCURRENCE.getTime() + offsetMs);
  const ran: string[][] = [];
  for (const offsetMs of [-60_000, -30_000, 119_000, 120_000]) {
    await scheduler.tick(at(offsetMs));
    await scheduler.idle();
    ran.push(context.requests.splice(0).map(({ trigger }) => trigger.schedule.occurrence));
  }
  // Startup defers the overdue 09:55 occurrence; the 10:00 occurrence keeps its fixed phase.
  expect(ran).toEqual([[], ['2026-09-14T09:55:00.000Z'], [], ['2026-09-14T10:00:00.000Z']]);
});

it('never retries a failed occurrence, including after scheduler restart', async () => {
  const execute = vi.spyOn(context.pool, 'execute').mockResolvedValue({
    workflowHash: 'test',
    failed: { stepIndex: 0, error: new Error('query failed'), outputs: [] },
  });
  const first = context.create();
  await first.tick(TEST_NOW);
  await first.idle();
  await first.dispose();
  const second = context.create();
  await second.tick(TEST_NOW);
  await second.idle();
  expect(execute).toHaveBeenCalledTimes(1);
  await second.tick(TEST_NEXT);
  await second.idle();
  expect(execute).toHaveBeenCalledTimes(2);
});

it('deduplicates two scheduler instances and subsequent ticks', async () => {
  const first = context.create({ holder: 'first' });
  const second = context.create({ holder: 'second' });
  await Promise.all([first.tick(TEST_NOW), second.tick(TEST_NOW)]);
  await Promise.all([first.idle(), second.idle()]);
  await Promise.all([first.tick(TEST_NOW), second.tick(TEST_NOW)]);
  expect(context.requests).toHaveLength(1);
});

it('carries only successfully published detector state into later occurrences', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const first = context.create();
  await first.tick(TEST_NOW);
  await first.idle();
  await first.dispose();
  const second = context.create();
  await second.tick(TEST_NEXT);
  await second.idle();
  expect(context.requests.map(({ state }) => state)).toEqual([
    null,
    { entries: { seed: { value: 1 } } },
  ]);
  expect(
    workflowStoreValue((await context.store.load([await context.position()]))[0]!).state,
  ).toEqual({ entries: { seed: { value: 2 } } });
});

it('drains: a run in flight finishes and commits while no new occurrence is admitted', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const { promise: blocked, resolve: finish } = Promise.withResolvers<void>();
  const execute = context.pool.execute;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await blocked;
    return execute(request);
  });
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  const deadline = new AbortController();
  const draining = scheduler.drain(deadline.signal);
  // A tick after the drain started admits nothing, even with the next occurrence due.
  await scheduler.tick(TEST_NEXT);
  finish();
  await draining;
  expect({
    occurrences: context.requests.map(({ trigger }) => trigger.schedule.occurrence),
    committed: workflowStoreValue((await context.store.load([await context.position()]))[0]!).state,
  }).toEqual({
    occurrences: ['2026-09-14T10:00:00.000Z'],
    committed: { entries: { seed: { value: 1 } } },
  });
});

it('aborts the runs still executing when the drain deadline ends', async () => {
  const aborted = Promise.withResolvers<void>();
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise((resolve) =>
      request.signal.addEventListener('abort', resolve, { once: true }),
    );
    aborted.resolve();
    throw request.signal.reason;
  });
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  const deadline = new AbortController();
  const draining = scheduler.drain(deadline.signal);
  deadline.abort();
  await draining;
  await aborted.promise;
});

it('backfills oldest first and seeds each occurrence from its predecessor', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_STATEFUL,
      schedule: { every: '5m', catch_up: { backfill: { limit: 2 } } },
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  const counts = [];
  for (let elapsed = 0; elapsed <= 90_000; elapsed += 5000) {
    await scheduler.tick(new Date(afterDue(4).getTime() + elapsed));
    await scheduler.idle();
    counts.push(context.requests.length);
  }
  expect(counts[0]).toBe(1);
  expect(new Set(counts)).toEqual(new Set([1, 2, 3, 4]));
  expect(
    context.requests.map(({ trigger, state }) => ({ at: trigger.schedule.occurrence, state })),
  ).toEqual([
    { at: '2026-09-14T10:00:00.000Z', state: null },
    { at: '2026-09-14T10:10:00.000Z', state: { entries: { seed: { value: 1 } } } },
    { at: '2026-09-14T10:15:00.000Z', state: { entries: { seed: { value: 2 } } } },
    { at: '2026-09-14T10:20:00.000Z', state: { entries: { seed: { value: 3 } } } },
  ]);
});

it('does not consume disabled, invalid, unscheduled or unresolved workflows', async () => {
  const source = {
    listWorkflows: async () => testListing(context.workflows),
    validate: async () => ['invalid'],
    ...context.leases,
  };
  const scheduler = context.create({ source });
  await scheduler.tick(TEST_NOW);
  expect((await context.position()).lastAttempted).toBeNull();
  source.validate = async () => [];
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_DEFINITION,
      enabled: false,
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  await scheduler.tick(TEST_NOW);
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_DEFINITION,
      schedule: false,
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  await scheduler.tick(TEST_NOW);
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_DEFINITION,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  source.lease = async () => {
    throw new Error('invalid view');
  };
  await scheduler.tick(TEST_NOW);
  expect((await context.position()).lastAttempted).toBeNull();
  expect(context.requests).toHaveLength(0);
});

it('reads and plans a workflow again only once its next occurrence can fall due', async () => {
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  const read = vi.spyOn(context.store, 'read');
  // The first tick after the run reads the advanced position and finds nothing due; ticks
  // within one lease TTL after that read read nothing, and the occurrence's due time reads again.
  await scheduler.tick(new Date(TEST_NOW.getTime() + 5000));
  await scheduler.tick(new Date(TEST_NOW.getTime() + 20_000));
  await scheduler.tick(TEST_NEXT);
  await scheduler.idle();
  expect({
    reads: read.mock.calls.map(([refs]) => refs),
    occurrences: context.requests.map(({ trigger }) => trigger.schedule.occurrence),
  }).toEqual({
    reads: [[TEST_REF], [TEST_REF]],
    occurrences: ['2026-09-14T10:00:00.000Z', '2026-09-14T10:05:00.000Z'],
  });
});

it('reads a workflow again within two lease TTLs after a read that found nothing due', async () => {
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  const read = vi.spyOn(context.store, 'read');
  await scheduler.tick(new Date(TEST_NOW.getTime() + 5000));
  await scheduler.tick(new Date(TEST_NOW.getTime() + 34_000));
  await scheduler.tick(new Date(TEST_NOW.getTime() + 65_000));
  expect(read.mock.calls.map(([refs]) => refs)).toEqual([[TEST_REF], [TEST_REF]]);
});

it("offers another instance's continuation once that instance stopped", async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const { promise: blocked, resolve: finish } = Promise.withResolvers<void>();
  const occurrences: string[] = [];
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    occurrences.push(request.trigger.schedule.occurrence);
    if (occurrences.length > 1) {
      return { workflowHash: 'test', completed: { outputs: [] } };
    }
    await blocked;
    await request.onProgress(encodeStepValue(1));
    return { workflowHash: 'test', yielded: { outputs: [] } };
  });
  const yielding = context.create();
  const resuming = context.create();
  await yielding.tick(TEST_NOW);
  // The other instance's run is in flight, so this tick reads its admission and finds nothing due.
  await resuming.tick(new Date(TEST_NOW.getTime() + 5000));
  finish();
  await yielding.idle();
  await yielding.dispose();
  expect((await context.position()).continuing).toBe(true);
  await resuming.tick(new Date(TEST_NOW.getTime() + 10_000));
  await resuming.idle();
  expect(occurrences).toHaveLength(1);
  await resuming.tick(new Date(TEST_NOW.getTime() + 65_000));
  await resuming.idle();
  expect(occurrences).toEqual(['2026-09-14T10:00:00.000Z', '2026-09-14T10:00:00.000Z']);
});

it('does not retry a continuation slice stopped after admission', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const saved = encodeStepValue(1);
  const runs: Array<{ occurrence: string; runId: string; resumed: boolean }> = [];
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    runs.push({
      occurrence: request.trigger.schedule.occurrence,
      runId: request.runId,
      resumed: request.progress !== null,
    });
    if (runs.length === 1) {
      await request.onProgress(saved);
      return { workflowHash: 'test', yielded: { outputs: [] } };
    }
    if (runs.length === 2) {
      // The slice remains pending until disposal aborts it, simulating a mid-slice kill.
      return new Promise<never>((_, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason));
      });
    }
    return { workflowHash: 'test', completed: { outputs: [] } };
  });
  const killed = context.create();
  await killed.tick(TEST_NOW);
  await killed.idle();
  await killed.tick(new Date(TEST_NOW.getTime() + 5000));
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  expect((await context.position()).continuing).toBe(false);
  await killed.dispose();
  const other = context.create();
  await other.tick(new Date(TEST_NOW.getTime() + 65_000));
  await other.idle();
  expect(runs).toHaveLength(2);
  await other.tick(TEST_NEXT);
  await other.idle();
  expect(runs).toEqual([
    { occurrence: TEST_OCCURRENCE.toISOString(), runId: runs[0]!.runId, resumed: false },
    { occurrence: TEST_OCCURRENCE.toISOString(), runId: runs[0]!.runId, resumed: true },
    { occurrence: runs[2]!.occurrence, runId: runs[2]!.runId, resumed: true },
  ]);
  expect(runs[2]!.occurrence).not.toBe(TEST_OCCURRENCE.toISOString());
  expect(runs[2]!.runId).not.toBe(runs[0]!.runId);
});

it('reads a workflow whose schedule object changed', async () => {
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  await scheduler.tick(new Date(TEST_NOW.getTime() + 5000));
  const read = vi.spyOn(context.store, 'read');
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_DEFINITION,
      schedule: { ...TEST_SCHEDULE },
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  await scheduler.tick(new Date(TEST_NOW.getTime() + 10_000));
  expect(read.mock.calls.map(([refs]) => refs)).toEqual([[TEST_REF]]);
});

it('offers a continuation its own run committed after a tick found nothing due', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const { promise: blocked, resolve: finish } = Promise.withResolvers<void>();
  const occurrences: string[] = [];
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    occurrences.push(request.trigger.schedule.occurrence);
    if (occurrences.length > 1) {
      return { workflowHash: 'test', completed: { outputs: [] } };
    }
    await blocked;
    await request.onProgress(encodeStepValue(1));
    return { workflowHash: 'test', yielded: { outputs: [] } };
  });
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  // The run is still in flight, so this tick reads the admitted position and finds nothing due.
  await scheduler.tick(new Date(TEST_NOW.getTime() + 5000));
  finish();
  await scheduler.idle();
  expect((await context.position()).continuing).toBe(true);
  await scheduler.tick(new Date(TEST_NOW.getTime() + 10_000));
  await scheduler.idle();
  expect(occurrences).toEqual(['2026-09-14T10:00:00.000Z', '2026-09-14T10:00:00.000Z']);
});

it('validates and resolves the view of a file once per tick for all of its due workflows', async () => {
  const resolved = WorkflowNode.of(
    {
      ...TEST_DEFINITION,
      schedule: { every: '5m', phase: { fixed: '0s' } },
    },
    { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  context.workflows.splice(
    0,
    1,
    ...['a', 'b'].map((name) => ({
      ref: `@frames/test.workflows.json#${name}`,
      path: '@frames/test.workflows.json',
      resolved,
      contextDocuments: [],
    })),
  );
  const validate = vi.fn(async () => []);
  const lease = vi.fn(async () => {
    throw new Error('invalid view');
  });
  const warnings: unknown[] = [];
  const scheduler = context.create({
    logger: {
      ...SILENT_LOGGER,
      warn: (...args: unknown[]) => {
        warnings.push(args[1]);
      },
    },
    source: {
      listWorkflows: async () => testListing(context.workflows),
      validate,
      lease,
      leaseBuilt: context.leases.leaseBuilt,
    },
  });
  await scheduler.tick(new Date(TEST_OCCURRENCE.getTime() + 1000));
  await scheduler.idle();
  expect({
    validate: validate.mock.calls,
    leases: lease.mock.calls.length,
    warnings,
    requests: context.requests.length,
  }).toEqual({
    validate: [['@frames/test.workflows.json']],
    leases: 2,
    warnings: [
      'Scheduled workflow skipped: view resolution failed (invalid view)',
      'Scheduled workflow skipped: view resolution failed (invalid view)',
    ],
    requests: 0,
  });
});

it('takes one instance lease for an occurrence that waits for capacity across ticks', async () => {
  const path = '@frames/test.workflows.json';
  const refs = ['a', 'b'].map((name) => `${path}#${name}`);
  context.workflows.splice(
    0,
    1,
    ...refs.map((ref) => ({
      ref,
      path,
      resolved: WorkflowNode.of(
        { ...TEST_DEFINITION, schedule: { every: '5m', phase: { fixed: '0s' } } },
        { ref, contextDocuments: [] },
        TEST_NODE_HOST,
      ),
    })),
  );
  const { promise: blocked, resolve: finish } = Promise.withResolvers<void>();
  const execute = vi.spyOn(context.pool, 'execute').mockImplementation(async () => {
    await blocked;
    return { workflowHash: 'test', completed: { outputs: [] } };
  });
  const { counts, lease } = countedLeases();
  const scheduler = context.create({
    capacity: 1,
    // Within one poll interval of its due time an occurrence is offered on every tick.
    pollIntervalMs: 60_000,
    source: {
      listWorkflows: async () => testListing(context.workflows),
      validate: async () => [],
      lease,
      leaseBuilt: context.leases.leaseBuilt,
    },
  });
  // One run takes the capacity; the occurrence of the other workflow waits through two more ticks.
  for (const elapsed of [1000, 6000, 11_000]) {
    await scheduler.tick(new Date(TEST_OCCURRENCE.getTime() + elapsed));
  }
  const waiting = { taken: [...counts.taken].sort(), open: counts.open };
  finish();
  await scheduler.idle();

  expect({ waiting, runs: execute.mock.calls.length, open: counts.open }).toEqual({
    waiting: { taken: refs, open: 2 },
    runs: 2,
    open: 0,
  });
});

it('releases the instance leases of a workflow whose later occurrence fails to lease', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    { ...TEST_DEFINITION, schedule: { every: '5m', catch_up: { backfill: { limit: 2 } } } },
    { ref: TEST_REF, contextDocuments: [] },
    TEST_NODE_HOST,
  );
  // The first tick runs one occurrence. The next plans the missed occurrences
  // together, because the oldest fell due within one poll interval.
  const { counts, lease } = countedLeases((call) => call !== 3);
  const scheduler = context.create({
    pollIntervalMs: 3_600_000,
    source: {
      listWorkflows: async () => testListing(context.workflows),
      validate: async () => [],
      lease,
      leaseBuilt: context.leases.leaseBuilt,
    },
  });
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  await scheduler.tick(afterDue(4));
  await scheduler.idle();

  expect({ taken: counts.taken.length, open: counts.open, runs: context.requests.length }).toEqual({
    taken: 2,
    open: 0,
    runs: 1,
  });
});

it('pauses while the source is unavailable and logs each reason once', async () => {
  const outcomes: (string | null)[] = [null, 'r1', 'r1', 'r2', null, 'r2'];
  const logged: unknown[] = [];
  const scheduler = context.create({
    logger: {
      ...SILENT_LOGGER,
      error: (first: unknown) => {
        logged.push(first);
      },
    },
    source: {
      listWorkflows: async () => {
        const reason = outcomes.shift()!;
        if (reason !== null) {
          throw new WorkflowSourceUnavailableError(reason, { cause: null });
        }
        return testListing(context.workflows);
      },
      validate: async () => [],
      ...context.leases,
    },
  });
  const started: number[] = [];
  for (let tick = 0; tick < 6; tick += 1) {
    await scheduler.tick(afterDue(tick));
    await scheduler.idle();
    started.push(context.requests.length);
  }
  // Runs start only in the two ticks whose listing succeeded.
  expect(started).toEqual([1, 1, 1, 1, 2, 2]);
  expect(logged.map((error) => error instanceof Error && error.message)).toEqual([
    'r1',
    'r2',
    'r2',
  ]);
});

it('runs housekeeping outside the tick and drains exports on disposal', async () => {
  let finish!: () => void;
  const housekeeping = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const drain = vi.fn(async () => {});
  const scheduler = context.create({ housekeeping: () => housekeeping, drain });
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  expect(context.requests).toHaveLength(1);
  finish();
  await scheduler.dispose();
  expect(drain).toHaveBeenCalledOnce();
});

it('performs no historical scan on startup', async () => {
  const find = vi.spyOn(context.wd, 'find');
  const scheduler = context.create({ pollIntervalMs: 60000 });
  scheduler.start();
  await scheduler.idle();
  expect(find).not.toHaveBeenCalled();
});

it('shares admission and carried state across independently opened local stores', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const open = () => {
    const coordinator = new LocalCoordinator({
      directory: join(context.directory, '.data/coordination'),
    });
    const layers = createAreaLayers({
      coordinator,
      files: context.wd,
      areas: DEFAULT_FILE_STORE_AREAS,
    });
    const store = new FileWorkflowStore({ layers, signal: context.lifetime.signal });
    return context.create({ coordinator, store });
  };
  const first = open();
  const second = open();
  await Promise.all([first.tick(TEST_NOW), second.tick(TEST_NOW)]);
  await Promise.all([first.idle(), second.idle()]);
  await Promise.all([first.dispose(), second.dispose()]);
  const restarted = open();
  await restarted.tick(TEST_NOW);
  await restarted.idle();
  expect(context.requests).toHaveLength(1);
  await restarted.tick(TEST_NEXT);
  await restarted.idle();
  expect(context.requests.map(({ state }) => state)).toEqual([
    null,
    { entries: { seed: { value: 1 } } },
  ]);
});

it('spreads startup across polls without consuming waiting occurrences', async () => {
  const refs = Array.from({ length: 20 }, (_, i) => `@frames/test.workflows.json#startup-${i}`);
  context.workflows.splice(
    0,
    1,
    ...refs.map((ref) => ({
      ref,
      path: '@frames/test.workflows.json',
      resolved: WorkflowNode.of(
        {
          ...TEST_DEFINITION,
          schedule: { every: '5m', phase: { fixed: '0s' } },
        },
        { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      contextDocuments: [],
    })),
  );
  const scheduler = context.create();
  const batches = [];
  for (let elapsed = 0; elapsed <= 30_000; elapsed += 5000) {
    const before = context.requests.length;
    await scheduler.tick(new Date(TEST_OCCURRENCE.getTime() + 60_000 + elapsed));
    await scheduler.idle();
    batches.push(context.requests.length - before);
    const started = new Set(context.requests.map((request) => request.workflowRef));
    const waiting = refs.filter((ref) => !started.has(ref));
    expect(
      (await context.store.read(waiting)).map(workflowStoreValue).map((p) => p.lastAttempted),
    ).toEqual(waiting.map(() => null));
  }
  expect(context.requests).toHaveLength(refs.length);
  expect(batches.filter((count) => count > 0).length).toBeGreaterThan(1);
  expect(new Set(context.requests.map((request) => request.trigger.schedule.occurrence))).toEqual(
    new Set([TEST_OCCURRENCE.toISOString()]),
  );
});

function pickSpanIds({ traceId, spanId }: SpanContext) {
  return { traceId, spanId };
}

it.each([2000, 7000])(
  'schedules non-overlapping ticks from their start after a %ims tick',
  async (duration) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const scheduler = context.create();
    const starts: number[] = [];
    let active = 0;
    let peak = 0;
    vi.spyOn(scheduler, 'tick').mockImplementation(async () => {
      starts.push(performance.now());
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setTimeout(resolve, duration));
      active -= 1;
    });
    try {
      scheduler.start();
      await vi.advanceTimersByTimeAsync(5000 + duration);
      await vi.advanceTimersByTimeAsync(Math.max(0, 5000 - duration) + 1);
      expect({ count: starts.length, peak }).toEqual({ count: 2, peak: 1 });
      expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(Math.max(5000, duration));
      expect(starts[1]! - starts[0]!).toBeLessThanOrEqual(Math.max(5000, duration) + 1);
      await vi.advanceTimersByTimeAsync(duration);
    } finally {
      await scheduler.dispose();
      vi.useRealTimers();
    }
  },
);
