import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { initializeIdentity } from '@noemata/frames/shared/workflows/detection/identity_initialization.ts';
import { WorkflowYield } from '@noemata/frames/shared/workflows/runtime/workflow_yield.ts';
import { encodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import {
  ATTR_NOEMATA_SCHEDULER_ADMITTED,
  ATTR_NOEMATA_SCHEDULER_ELIGIBLE,
  ATTR_NOEMATA_SCHEDULER_INFLIGHT,
  ATTR_NOEMATA_SCHEDULER_LAUNCHED,
} from '@noemata/telemetry/semconv';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { workflowLeaseOf } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { workflowStoreValue } from '../store/workflow_store.ts';
import {
  afterDue,
  captureSpans,
  schedulerTestContext,
  TEST_DEFINITION,
  TEST_NEXT,
  TEST_NOW,
  TEST_OCCURRENCE,
  TEST_REF,
  TEST_SCHEDULE,
  TEST_STATEFUL,
} from './scheduler_test_context.ts';
import {
  dispatchCandidate,
  WorkflowRunDispatcher,
  type DispatchCandidate,
} from './workflow_run_dispatcher.ts';
import { occurrenceWindow, schedulePhase } from './schedule_math.ts';

let context: Awaited<ReturnType<typeof schedulerTestContext>>;
const dispatchers: WorkflowRunDispatcher[] = [];
beforeEach(async () => {
  context = await schedulerTestContext();
});
afterEach(async () => {
  context.lifetime.abort();
  await Promise.all(dispatchers.splice(0).map((dispatcher) => dispatcher.dispose()));
  await context.dispose();
});

function dispatcher(capacity = 2, holder = 'test', commitWindowMs = 0) {
  const result = new WorkflowRunDispatcher({
    store: context.store,
    coordinator: context.coordinator,
    pool: context.pool,
    leaseBuilt: context.leases.leaseBuilt,
    capacity,
    commitWindowMs,
    holder,
    signal: context.lifetime.signal,
    logger: SILENT_LOGGER,
    leaseTTLMs: 1000,
    heartbeatMs: 10,
    onContinuation: () => {},
  });
  dispatchers.push(result);
  return result;
}

async function candidate(
  ref: string,
  minutes: number,
  stateful = false,
  phaseMs = schedulePhase(TEST_SCHEDULE, ref),
): Promise<DispatchCandidate> {
  const occurrence = new Date(TEST_OCCURRENCE.getTime() + minutes * 60000);
  const definition = stateful ? TEST_STATEFUL : TEST_DEFINITION;
  const resolved = WorkflowNode.of(
    definition,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  return dispatchCandidate({
    workflow: { ref, path: '@frames/test.workflows.json', resolved },
    occurrence,
    phaseMs,
    lease: workflowLeaseOf(resolved),
    window: occurrenceWindow(TEST_SCHEDULE, occurrence),
    position: await context.position(ref),
  });
}

it('bounds capacity and serializes stateful occurrences while stateless occurrences overlap', async () => {
  const release: Array<() => void> = [];
  const execute = context.pool.execute;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise<void>((resolve) => {
      release.push(resolve);
      request.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return execute(request);
  });
  const dispatch = dispatcher(3);
  await dispatch.offer(
    await Promise.all([
      candidate(TEST_REF, 0, true),
      candidate(TEST_REF, 5, true),
      candidate(`${TEST_REF}2`, 0),
      candidate(`${TEST_REF}2`, 5),
    ]),
  );
  await dispatch.settled();
  expect(release).toHaveLength(3);
  for (const done of release.splice(0)) {
    done();
  }
  await vi.waitFor(() => expect(release).toHaveLength(1));
  release[0]!();
  await dispatch.idle();
  expect(context.requests).toHaveLength(4);
  expect(
    context.requests
      .filter((request) => request.workflowRef === TEST_REF)
      .map((request) => request.state),
  ).toEqual([null, { entries: { seed: { value: 1 } } }]);
});

it('releases the instance lease and the coordinator lease of a run whose launch throws', async () => {
  const releases = vi.spyOn(context.coordinator, 'releaseMany');
  const offered = await candidate(TEST_REF, 0);
  const released = vi.fn();
  const dispatch = dispatcher();
  // A launch combines the dispatcher's signal with the signal of the run.
  const any = AbortSignal.any.bind(AbortSignal);
  const combine = vi.spyOn(AbortSignal, 'any').mockImplementation((signals) => {
    if (signals.length === 2 && signals[0] === context.lifetime.signal) {
      throw new Error('The launch failed.');
    }
    return any(signals);
  });
  await dispatch.offer([{ ...offered, lease: { ...offered.lease, [Symbol.dispose]: released } }]);
  await dispatch.idle();
  combine.mockRestore();

  expect({
    instance: released.mock.calls.length,
    coordinator: releases.mock.calls.map(([keys]) => keys.length),
    runs: context.requests.length,
  }).toEqual({ instance: 1, coordinator: [1], runs: 0 });
});

it('commits and releases the runs that finish within one commit window together', async () => {
  const execute = context.pool.execute;
  let started = 0;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    // The runs finish 15 ms apart, all within the 200 ms window of the first.
    await new Promise((resolve) => setTimeout(resolve, 15 * started++));
    return execute(request);
  });
  const commits = vi.spyOn(context.store, 'commit');
  const releases = vi.spyOn(context.coordinator, 'releaseMany');
  const dispatch = dispatcher(3, 'test', 200);
  const refs = [TEST_REF, `${TEST_REF}2`, `${TEST_REF}3`];
  await dispatch.offer(await Promise.all(refs.map((ref) => candidate(ref, 0, true))));
  await dispatch.idle();
  expect(commits.mock.calls.map(([writes]) => writes.length)).toEqual([3]);
  expect(releases.mock.calls.map(([keys]) => keys.length)).toEqual([3]);
});

it('releases the runs that finish without a commit within one commit window together', async () => {
  const execute = context.pool.execute;
  let started = 0;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 15 * started++));
    return execute(request);
  });
  const commits = vi.spyOn(context.store, 'commit');
  const releases = vi.spyOn(context.coordinator, 'releaseMany');
  const dispatch = dispatcher(3, 'test', 200);
  const refs = [TEST_REF, `${TEST_REF}2`, `${TEST_REF}3`];
  await dispatch.offer(await Promise.all(refs.map((ref) => candidate(ref, 0))));
  await dispatch.idle();
  expect(commits).not.toHaveBeenCalled();
  expect(releases.mock.calls.map(([keys]) => keys.length)).toEqual([3]);
});

it('admits the occurrence that fell due first when capacity is short', async () => {
  const release: Array<() => void> = [];
  const execute = context.pool.execute;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise<void>((resolve) => {
      release.push(resolve);
      request.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return execute(request);
  });
  const dispatch = dispatcher(1);
  await dispatch.offer([
    await candidate(`${TEST_REF}_late`, 0, false, 240_000),
    await candidate(`${TEST_REF}_early`, 0, false, 30_000),
    await candidate(`${TEST_REF}_middle`, 0, false, 120_000),
  ]);
  for (let started = 1; started <= 3; started++) {
    await vi.waitFor(() => expect(release).toHaveLength(started));
    release[started - 1]!();
  }
  await dispatch.idle();
  expect(context.requests.map((request) => request.workflowRef)).toEqual([
    `${TEST_REF}_early`,
    `${TEST_REF}_middle`,
    `${TEST_REF}_late`,
  ]);
});

it("fills free slots with each workflow's earliest due occurrence, least recently admitted first", async () => {
  const release: Array<() => void> = [];
  const execute = context.pool.execute;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise<void>((resolve) => {
      release.push(resolve);
      request.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return execute(request);
  });
  const dispatch = dispatcher(2);
  await dispatch.offer([
    await candidate(`${TEST_REF}_z`, 0, false, 120_000),
    await candidate(`${TEST_REF}_x`, 5, false, 0),
    await candidate(`${TEST_REF}_y`, 0, false, 60_000),
    await candidate(`${TEST_REF}_x`, 0, false, 0),
  ]);
  await vi.waitFor(() => expect(release).toHaveLength(2));
  for (const done of release.splice(0)) {
    done();
  }
  await vi.waitFor(() => expect(release).toHaveLength(2));
  for (const done of release.splice(0)) {
    done();
  }
  await dispatch.idle();
  expect(
    context.requests.map(
      (request) =>
        `${request.workflowRef.slice(TEST_REF.length)} ${request.trigger.schedule.occurrence}`,
    ),
  ).toEqual([
    '_x 2026-09-14T10:00:00.000Z',
    '_y 2026-09-14T10:00:00.000Z',
    '_z 2026-09-14T10:00:00.000Z',
    '_x 2026-09-14T10:05:00.000Z',
  ]);
});

it('records what each pull found eligible, admitted and launched', async () => {
  const spans = captureSpans();
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise<void>((resolve) => {
      request.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return { workflowHash: 'test', aborted: { outputs: [] } };
  });
  const dispatch = dispatcher(1);
  await dispatch.offer(
    await Promise.all([
      candidate(TEST_REF, 0, true),
      candidate(TEST_REF, 5, true),
      candidate(`${TEST_REF}2`, 0),
    ]),
  );
  await dispatch.settled();
  spans.dispose();
  // The first pull fills the one slot; the second finds the slot taken and the
  // stateful workflow's next occurrence blocked behind its running one.
  expect(spans.attributes('scheduler.pull')).toEqual([
    {
      [ATTR_NOEMATA_SCHEDULER_INFLIGHT]: 0,
      [ATTR_NOEMATA_SCHEDULER_ELIGIBLE]: 2,
      [ATTR_NOEMATA_SCHEDULER_ADMITTED]: 1,
      [ATTR_NOEMATA_SCHEDULER_LAUNCHED]: 1,
    },
    {
      [ATTR_NOEMATA_SCHEDULER_INFLIGHT]: 1,
      [ATTR_NOEMATA_SCHEDULER_ELIGIBLE]: 1,
      [ATTR_NOEMATA_SCHEDULER_ADMITTED]: 0,
      [ATTR_NOEMATA_SCHEDULER_LAUNCHED]: 0,
    },
  ]);
});

it('does not execute before the admission write has completed', async () => {
  const original = context.store.admit.bind(context.store);
  let finish!: () => void;
  vi.spyOn(context.store, 'admit').mockImplementation(async (writes) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return original(writes);
  });
  const dispatch = dispatcher();
  const offered = dispatch.offer([await candidate(TEST_REF, 0)]);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(context.requests).toHaveLength(0);
  finish();
  await offered;
  await dispatch.idle();
  expect(context.requests).toHaveLength(1);
});

it('aborts execution on lease loss and leaves the occurrence consumed', async () => {
  const execute = vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    await new Promise<void>((resolve) => {
      request.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return { workflowHash: 'test', aborted: { outputs: [] } };
  });
  const dispatch = dispatcher();
  await dispatch.offer([await candidate(TEST_REF, 0, true)]);
  vi.spyOn(context.coordinator, 'leaseMany').mockResolvedValue(new Map());
  await dispatch.idle();
  expect(execute).toHaveBeenCalledOnce();
  expect((await context.position()).lastAttempted).toBe('2026-09-14T10:00:00.000Z');
});

it('gives capacity back after a store failure and does not retry an already consumed occurrence', async () => {
  const dispatch = dispatcher(1);
  vi.spyOn(context.store, 'load').mockRejectedValueOnce(new Error('storage unavailable'));
  await dispatch.offer([await candidate(TEST_REF, 0)]);
  await dispatch.idle();
  expect(context.requests).toHaveLength(0);
  await dispatch.offer([await candidate(TEST_REF, 5)]);
  await dispatch.idle();
  expect(context.requests).toHaveLength(1);
});

it('retains completed initialization batches and discards failed batch progress', async () => {
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/test.workflows.json#test',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const ranges: Array<{ start: number; end: number }> = [];
  let fail = false;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    const end = Date.parse(request.window!.to);
    try {
      const table = await initializeIdentity({
        range: { start: end - 900000, end },
        maxSourceRangeMs: 300000,
        identity: 'identity',
        signal: request.signal,
        progress: { get: () => request.progress, persist: request.onProgress },
        merge: (_prior, batch) => batch,
        query: async (range) => {
          ranges.push(range);
          if (fail) {
            throw new Error('query failed');
          }
          return Table.fromArrays({ processed_through: [range.end] });
        },
      });
      const output = { entries: { seed: encodeStepValue(table) } };
      await request.onStepCompleted({ index: 0, output });
      return { workflowHash: 'test', completed: { outputs: [output] } };
    } catch (error) {
      if (WorkflowYield.is(error)) {
        return { workflowHash: 'test', yielded: { outputs: [] } };
      }
      throw error;
    }
  });
  const first = context.create();
  await first.tick(TEST_NOW);
  await first.idle();
  const saved = workflowStoreValue((await context.store.load([await context.position()]))[0]!);
  expect(saved.continuation).not.toBeNull();
  expect((await context.position()).continuing).toBe(true);
  // The yielded run released its lease, so another instance resumes the
  // continuation under the occurrence that yielded while the first still runs.
  const second = context.create();
  fail = true;
  await second.tick(TEST_NEXT);
  await second.idle();
  expect(workflowStoreValue((await context.store.load([await context.position()]))[0]!)).toEqual(
    saved,
  );
  // The failed slice is not offered again; the next due occurrence continues from the saved progress.
  expect((await context.position()).continuing).toBe(false);
  expect(ranges).toHaveLength(2);
  await second.tick(TEST_NEXT);
  await second.idle();
  expect(ranges).toHaveLength(3);
  fail = false;
  await second.tick(afterDue(2));
  await second.idle();
  await second.tick(afterDue(2));
  await second.idle();
  expect(
    ranges.map(({ start, end }) => [new Date(start).toISOString(), new Date(end).toISOString()]),
  ).toEqual([
    ['2026-09-14T09:45:00.000Z', '2026-09-14T09:50:00.000Z'],
    ['2026-09-14T09:50:00.000Z', '2026-09-14T09:55:00.000Z'],
    ['2026-09-14T09:50:00.000Z', '2026-09-14T09:55:00.000Z'],
    ['2026-09-14T09:50:00.000Z', '2026-09-14T09:55:00.000Z'],
    ['2026-09-14T09:55:00.000Z', '2026-09-14T10:00:00.000Z'],
  ]);
  expect(
    workflowStoreValue((await context.store.load([await context.position()]))[0]!).continuation,
  ).toBeNull();
  await Promise.all([first.dispose(), second.dispose()]);
});

it("admits a free workflow when another dispatcher holds the first workflow's lease", async () => {
  const held = `${TEST_REF}_held`;
  const free = `${TEST_REF}_free`;
  let release = () => {};
  const execute = context.pool.execute;
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    if (request.workflowRef === held) {
      await new Promise<void>((resolve) => {
        release = resolve;
        request.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    return execute(request);
  });
  const other = dispatcher(1, 'other');
  await other.offer([await candidate(held, 0, true)]);
  await other.settled();

  const dispatch = dispatcher(1);
  const offer = async (minutes: number) =>
    dispatch.offer([
      await candidate(held, 5, true, 0),
      await candidate(free, minutes, false, 60_000),
    ]);
  await offer(0);
  await vi.waitFor(() =>
    expect(context.requests.map((request) => request.workflowRef)).toContain(free),
  );
  await dispatch.idle();

  // The workflow with the held lease stays behind the free workflow on later offers.
  const spans = captureSpans();
  await offer(5);
  await vi.waitFor(() =>
    expect(context.requests.filter((request) => request.workflowRef === free)).toHaveLength(2),
  );
  await dispatch.idle();
  spans.dispose();
  expect(spans.attributes('scheduler.pull')[0]![ATTR_NOEMATA_SCHEDULER_LAUNCHED]).toBe(1);
  release();
  await other.idle();
});
