import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { Table } from '@noemata/table/table.ts';
import { encodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import {
  ALERT_RETIREMENT_CONTEXT_KEY,
  ALERT_RETIREMENT_EVALUATION_KEY,
  ALERT_STATE_KEY,
} from '@noemata/frames/shared/workflows/detection/alert_state.ts';
import {
  ALERT_RETIREMENT_CONTEXT_VERSION,
  type AlertRetirementContext,
} from '@noemata/frames/shared/workflows/detection/alert_compiler.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { workflowLeaseOf } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { retireWorkflowAlerts } from '../executor/retire_workflow_alerts.ts';
import type { WorkflowExecutionRequest } from '../executor/workflow_executor_pool.ts';
import { workflowStoreValue } from '../store/workflow_store.ts';
import { dispatchCandidate, WorkflowRunDispatcher } from './workflow_run_dispatcher.ts';
import {
  schedulerTestContext,
  TEST_REF,
  TEST_NEXT,
  TEST_NOW,
  TEST_STATEFUL,
  testListing,
} from './scheduler_test_context.ts';

/** The view instance of the workflows without a host frame. */

const dispatchers: WorkflowRunDispatcher[] = [];
let context: Awaited<ReturnType<typeof schedulerTestContext>>;
beforeEach(async () => {
  context = await schedulerTestContext();
  context.workflows[0]!.resolved = WorkflowNode.of(
    TEST_STATEFUL,
    {
      ref: '@frames/.local/instance/svc/.local/mine.workflows.json#rule',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
});
afterEach(async () => {
  context.lifetime.abort();
  await Promise.all(dispatchers.splice(0).map((dispatcher) => dispatcher.dispose()));
  await context.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Carried entries with one firing alert instance, its retirement context, and a user entry. */
function alertEntries(options: { context: boolean }) {
  return {
    seed: encodeStepValue(1),
    [ALERT_STATE_KEY]: encodeStepValue(
      Table.fromDocuments([
        { service: 'checkout', level: 'critical' },
        { service: 'cart', level: null },
      ]),
    ),
    ...(options.context && {
      [ALERT_RETIREMENT_CONTEXT_KEY]: encodeStepValue({
        version: ALERT_RETIREMENT_CONTEXT_VERSION,
        detection: {
          threshold: {
            from: 'traces',
            group_by: 'service',
            value: 'value',
            alert: { levels: { critical: { above: 1 } } },
          },
        },
        observedRoute: null,
        aggregateScalars: [],
        workflowFrame: null,
      } satisfies AlertRetirementContext),
      [ALERT_RETIREMENT_EVALUATION_KEY]: encodeStepValue(Table.fromDocuments([])),
    }),
  };
}

/** A pool whose scheduled runs carry `entries` and whose retirement runs retire one instance. */
function usePool(entries: ReturnType<typeof alertEntries>) {
  const runs: WorkflowExecutionRequest[] = [];
  context.pool.execute = async (request) => {
    runs.push(request);
    if (request.runId.startsWith('retire-')) {
      const retired = encodeStepValue(Table.fromDocuments([{ service: 'checkout' }]));
      return { workflowHash: 'retire', completed: { outputs: [retired] } };
    }
    const output = { entries };
    await request.onStepCompleted({ index: 0, output });
    return { workflowHash: 'test', completed: { outputs: [output] } };
  };
  return runs;
}

const summary = (runs: readonly WorkflowExecutionRequest[]) =>
  runs.map((run) => ({
    retire: run.runId.startsWith('retire-'),
    title: run.instance.workflow.definition.title,
    state: run.state === null ? null : Object.keys(run.state.entries).sort(),
  }));

async function storedEntries(): Promise<string[] | null> {
  const position = await context.position();
  const [saved] = await context.store.load([position]);
  const state = workflowStoreValue(saved!).state;
  return state === null ? null : Object.keys(state.entries).sort();
}

it('retires the previous version’s open alerts before the first run of a new version', async () => {
  const runs = usePool(alertEntries({ context: true }));
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  context.workflows[0]!.resolved = WorkflowNode.of(
    { ...TEST_STATEFUL, version: 2 },
    { ref: '@frames/.local/instance/svc/.local/mine.workflows.json#rule', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  await scheduler.tick(TEST_NEXT);
  await scheduler.idle();
  const carried = [
    ALERT_STATE_KEY,
    ALERT_RETIREMENT_CONTEXT_KEY,
    ALERT_RETIREMENT_EVALUATION_KEY,
    'seed',
  ].sort();
  expect(summary(runs)).toEqual([
    { retire: false, title: 'Test', state: null },
    { retire: true, title: 'Test', state: carried },
    { retire: false, title: 'Test', state: null },
  ]);
  const retirement = runs[1]!;
  expect(JSON.stringify(retirement.instance.workflow.definition.execute)).toContain(
    '"reason":"version"',
  );
  // Retirement records precede the new version's records, which carry the occurrence time.
  expect(Date.parse(retirement.window!.to)).toBe(Date.parse(runs[2]!.window!.to) - 1);
});

it('runs every retirement on one view instance of the empty view', async () => {
  const runs = usePool(alertEntries({ context: true }));
  for (const runId of ['retire-a', 'retire-b']) {
    await retireWorkflowAlerts({
      pool: context.pool,
      leaseBuilt: context.leases.leaseBuilt,
      runId,
      workflowRef: '@frames/.local/instance/svc/.local/mine.workflows.json#rule',
      title: 'Test',
      state: { entries: alertEntries({ context: true }) },
      reason: 'version',
      at: new Date(TEST_NOW),
      logger: SILENT_LOGGER,
      signal: context.lifetime.signal,
    });
  }
  const [first, second] = runs.map((run) => run.instance.view);
  expect({ runs: runs.length, sameView: first === second, hosted: first!.route !== null }).toEqual({
    runs: 2,
    sameView: true,
    hosted: false,
  });
});

it('keeps the state and retires nothing while the version is unchanged', async () => {
  const runs = usePool(alertEntries({ context: true }));
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  await scheduler.tick(TEST_NEXT);
  await scheduler.idle();
  expect(summary(runs).map(({ retire }) => retire)).toEqual([false, false]);
});

it.each([{ enabled: false }, { schedule: false as const }])(
  'retires the open alerts of a workflow changed to %o once and keeps its other state',
  async (change) => {
    const runs = usePool(alertEntries({ context: true }));
    const scheduler = context.create();
    await scheduler.tick(TEST_NOW);
    await scheduler.idle();
    context.workflows[0]!.resolved = WorkflowNode.of(
      { ...TEST_STATEFUL, ...change },
      { ref: '@frames/.local/instance/svc/.local/mine.workflows.json#rule', contextDocuments: [] },
      TEST_NODE_HOST,
    );
    await scheduler.tick(TEST_NEXT);
    await scheduler.idle();
    await scheduler.tick(TEST_NEXT);
    await scheduler.idle();
    expect(summary(runs).map(({ retire }) => retire)).toEqual([false, true]);
    expect(JSON.stringify(runs[1]!.instance.workflow.definition.execute)).toContain(
      '"reason":"disabled"',
    );
    expect(await storedEntries()).toEqual(['seed']);
  },
);

it('skips alert state written without a retirement context', async () => {
  const runs = usePool(alertEntries({ context: false }));
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  context.workflows[0]!.resolved = WorkflowNode.of(
    { ...TEST_STATEFUL, version: 2 },
    { ref: '@frames/.local/instance/svc/.local/mine.workflows.json#rule', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  await scheduler.tick(TEST_NEXT);
  await scheduler.idle();
  expect(summary(runs).map(({ retire }) => retire)).toEqual([false, false]);
});

it('leaves a disabled workflow without alert state unchanged', async () => {
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  const before = await context.position();
  context.workflows[0]!.resolved = WorkflowNode.of(
    {
      ...TEST_STATEFUL,
      enabled: false,
    },
    { ref: '@frames/.local/instance/svc/.local/mine.workflows.json#rule', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  await scheduler.tick(TEST_NEXT);
  await scheduler.idle();
  expect(await context.position()).toEqual(before);
});

it.each([{ enabled: false }, { schedule: false as const }])(
  'retires saved alerts when a replacement with %o has no stateful steps',
  async (change) => {
    const runs = usePool(alertEntries({ context: true }));
    const scheduler = context.create();
    await scheduler.tick(TEST_NOW);
    await scheduler.idle();
    context.workflows[0]!.resolved = WorkflowNode.of(
      {
        ...TEST_STATEFUL,
        ...change,
        execute: { steps: [{ '@expr/literal': 1 }] },
      },
      { ref: '@frames/.local/instance/svc/.local/mine.workflows.json#rule', contextDocuments: [] },
      TEST_NODE_HOST,
    );
    await scheduler.tick(TEST_NEXT);
    await scheduler.idle();
    expect(summary(runs).map(({ retire }) => retire)).toEqual([false, true]);
    expect(await storedEntries()).toEqual(['seed']);
  },
);

/** Holds a retirement open under a short lease after committing a firing alert. */
async function pendingRetirement() {
  usePool(alertEntries({ context: true }));
  const scheduler = context.create();
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  await scheduler.dispose();
  const started = Promise.withResolvers<WorkflowExecutionRequest>();
  const finish = Promise.withResolvers<void>();
  context.pool.execute = async (request) => {
    started.resolve(request);
    await Promise.race([
      finish.promise,
      new Promise<void>((resolve) => {
        request.signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
    return { workflowHash: 'retire', completed: { outputs: [] } };
  };
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const dispatcher = new WorkflowRunDispatcher({
    store: context.store,
    coordinator: context.coordinator,
    pool: context.pool,
    leaseBuilt: context.leases.leaseBuilt,
    capacity: 2,
    commitWindowMs: 0,
    holder: 'retirement-owner',
    signal: context.lifetime.signal,
    logger: SILENT_LOGGER,
    leaseTTLMs: 100,
    heartbeatMs: 10,
    onContinuation: () => {},
  });
  dispatchers.push(dispatcher);
  const retirement = dispatcher.retireDisabled(context.workflows);
  return { dispatcher, retirement, finish, request: await started.promise };
}

it('renews the retirement lease and releases it after saving state', async () => {
  const { retirement, finish, request } = await pendingRetirement();
  const leaseMany = vi.spyOn(context.coordinator, 'leaseMany');
  // Advance one heartbeat at a time and wait for its lease write to finish.
  // `vi.waitFor` also advances fake timers before each check, which can let the
  // clock reach lease expiry while the renewal's SQLite write is pending.
  for (let index = 0; index < 15; index += 1) {
    const before = leaseMany.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10);
    expect(leaseMany.mock.calls.length).toBe(before + 1);
    await leaseMany.mock.results.at(-1)!.value;
  }
  const key = `wf-chain:${TEST_REF}`;
  const claim = () =>
    context.coordinator.leaseMany([key], 'other', {
      ttlMs: 100,
      signal: context.lifetime.signal,
    });
  expect((await claim()).get(key)).toHaveProperty('lost');
  finish.resolve();
  await retirement;
  expect({ state: await storedEntries(), aborted: request.signal.aborted }).toEqual({
    state: ['seed'],
    aborted: true,
  });
  expect((await claim()).get(key)).toHaveProperty('held');
});

it('cancels retirement and preserves state when another owner takes the lease', async () => {
  const { retirement, request } = await pendingRetirement();
  const before = await context.position();
  const key = `wf-chain:${TEST_REF}`;
  await context.coordinator.releaseMany([key], 'retirement-owner', context.lifetime.signal);
  await context.coordinator.leaseMany([key], 'other', {
    ttlMs: 100,
    signal: context.lifetime.signal,
  });
  await vi.advanceTimersByTimeAsync(10);
  await retirement;
  expect({ position: await context.position(), aborted: request.signal.aborted }).toEqual({
    position: before,
    aborted: true,
  });
});

it('cancels an active retirement when the dispatcher is disposed', async () => {
  const { dispatcher, retirement, request } = await pendingRetirement();
  const before = await context.position();
  await dispatcher.dispose();
  await retirement;
  expect({ position: await context.position(), aborted: request.signal.aborted }).toEqual({
    position: before,
    aborted: true,
  });
});

it('waits for retirement before admitting another run of the same workflow', async () => {
  const { dispatcher, retirement, finish } = await pendingRetirement();
  const execute = vi.spyOn(context.pool, 'execute');
  await dispatcher.offer([
    dispatchCandidate({
      workflow: context.workflows[0]!,
      position: await context.position(),
      occurrence: TEST_NEXT,
      phaseMs: 0,
      lease: workflowLeaseOf(context.workflows[0]!.resolved),
      window: {
        from: TEST_NOW.toISOString(),
        to: TEST_NEXT.toISOString(),
        interval_ms: 300_000,
      },
    }),
  ]);
  expect(execute).not.toHaveBeenCalled();
  finish.resolve();
  await retirement;
  await dispatcher.idle();
  expect(execute).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0]![0].state).toEqual({ entries: { seed: encodeStepValue(1) } });
});

const LOCAL_REF = '@frames/.local/instance/svc/.local/mine.workflows.json#rule';

/**
 * A source whose listing reports a missing position as deleted the way the
 * frame-store source does: a local workflow with state while its file is
 * readable, a shared workflow once a publication recorded its deletion.
 */
function deletionSource(local: { readable: boolean }) {
  return {
    listWorkflows: async () =>
      testListing(context.workflows, (position) =>
        position.workflowRef === LOCAL_REF
          ? local.readable && position.state !== null
            ? 'rule'
            : null
          : (position.deleted?.title ?? null),
      ),
    validate: async () => [],
    ...context.leases,
  };
}

/** Ticks until the next deletion sweep has run: the scheduler sweeps on its first tick and every 12th after. */
async function untilSweep(scheduler: ReturnType<typeof context.create>) {
  for (let tick = 0; tick < 12; tick += 1) {
    await scheduler.tick(TEST_NEXT);
    await scheduler.idle();
  }
}

const retirements = (runs: readonly WorkflowExecutionRequest[]) =>
  runs
    .filter((run) => run.runId.startsWith('retire-'))
    .map((run) => ({
      ref: run.workflowRef,
      title: run.instance.workflow.definition.title,
      reason: /"reason":"(\w+)"/.exec(
        JSON.stringify(run.instance.workflow.definition.execute),
      )?.[1],
    }));

it('retires a deleted shared workflow once a publication records the deletion', async () => {
  const runs = usePool(alertEntries({ context: true }));
  const scheduler = context.create({ source: deletionSource({ readable: true }) });
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  context.workflows.splice(0);
  await untilSweep(scheduler);
  expect(retirements(runs)).toEqual([]);
  await context.store.markDeleted([
    { workflowRef: TEST_REF, revision: 'r2', title: 'Deleted rule' },
  ]);
  await untilSweep(scheduler);
  await untilSweep(scheduler);
  expect(retirements(runs)).toEqual([{ ref: TEST_REF, title: 'Deleted rule', reason: 'deleted' }]);
  expect((await context.position()).deleted).toBeNull();
  expect(await storedEntries()).toBeNull();
});

it('retires recorded deletions on its first tick', async () => {
  const runs = usePool(alertEntries({ context: true }));
  const first = context.create({ source: deletionSource({ readable: true }) });
  await first.tick(TEST_NOW);
  await first.idle();
  await first.dispose();
  context.workflows.splice(0);
  await context.store.markDeleted([{ workflowRef: TEST_REF, revision: 'r2', title: 'Test' }]);
  const second = context.create({ source: deletionSource({ readable: true }) });
  await second.tick(TEST_NEXT);
  await second.idle();
  expect(retirements(runs)).toEqual([{ ref: TEST_REF, title: 'Test', reason: 'deleted' }]);
});

it('retires a deleted local workflow while its file is readable', async () => {
  const runs = usePool(alertEntries({ context: true }));
  context.workflows[0]!.ref = LOCAL_REF;
  const local = { readable: false };
  const scheduler = context.create({ source: deletionSource(local) });
  await scheduler.tick(TEST_NOW);
  await scheduler.idle();
  await scheduler.tick(new Date(TEST_NOW.getTime() + 30_000));
  await scheduler.idle();
  context.workflows.splice(0);
  await untilSweep(scheduler);
  expect(retirements(runs)).toEqual([]);
  local.readable = true;
  await untilSweep(scheduler);
  await untilSweep(scheduler);
  expect(retirements(runs)).toEqual([{ ref: LOCAL_REF, title: 'rule', reason: 'deleted' }]);
});

it('retires alerts fired by a run whose workflow is deleted before its state commit', async () => {
  const runs: WorkflowExecutionRequest[] = [];
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  context.pool.execute = async (request) => {
    runs.push(request);
    if (request.runId.startsWith('retire-')) {
      return { workflowHash: 'retire', completed: { outputs: [] } };
    }
    started.resolve();
    await finish.promise;
    return {
      workflowHash: 'test',
      completed: { outputs: [{ entries: alertEntries({ context: true }) }] },
    };
  };
  const scheduler = context.create({ source: deletionSource({ readable: true }) });
  await scheduler.tick(TEST_NOW);
  await started.promise;
  context.workflows.splice(0);
  await context.store.markDeleted([{ workflowRef: TEST_REF, revision: 'r2', title: 'Test' }]);
  finish.resolve();
  await scheduler.idle();
  expect(await storedEntries()).toEqual(Object.keys(alertEntries({ context: true })).sort());
  await untilSweep(scheduler);
  expect(retirements(runs)).toEqual([{ ref: TEST_REF, title: 'Test', reason: 'deleted' }]);
  expect({ deleted: (await context.position()).deleted, state: await storedEntries() }).toEqual({
    deleted: null,
    state: null,
  });
});
