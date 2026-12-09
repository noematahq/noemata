import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { fixedWorkflowRuntimeHost } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import type {
  WorkflowExecutionRequest,
  WorkflowExecutorPool,
} from '../executor/workflow_executor_pool.ts';
import { FileWorkflowStore } from '../store/file_workflow_store.ts';
import { workflowStoreValue } from '../store/workflow_store.ts';
import { parseWorkflowDuration, schedulePhase } from './schedule_math.ts';
import {
  runtimeHostLeases,
  WorkflowScheduler,
  type WorkflowSchedulerOptions,
  type SchedulableWorkflow,
  type WorkflowSourceListing,
} from './workflow_scheduler.ts';

export const TEST_REF = '@frames/test.workflows.json#rule';
const TEST_EVERY = '5m';
export const TEST_SCHEDULE: ResolvedWorkflowSchedule = { every: TEST_EVERY };
export const TEST_PHASE_MS = schedulePhase(TEST_SCHEDULE, TEST_REF);
export const TEST_OCCURRENCE = new Date('2026-09-14T10:00:00.000Z');
/** One second after {@link TEST_OCCURRENCE} falls due for {@link TEST_REF}. */
export const TEST_NOW = afterDue(0);
/** One second after the occurrence following {@link TEST_OCCURRENCE} falls due. */
export const TEST_NEXT = afterDue(1);
export const TEST_DEFINITION: WorkflowDefinition = {
  enabled: true,
  title: 'Test',
  schedule: TEST_SCHEDULE,
  execute: { steps: [{ '@expr/literal': 1 }] },
};
export const TEST_STATEFUL: WorkflowDefinition = {
  ...TEST_DEFINITION,
  execute: { steps: [{ '@expr/literal': 1 }, { '@expr/set_workflow_state': 'seed' }] },
};

/** One second after the `n`th occurrence from {@link TEST_OCCURRENCE} falls due for {@link TEST_REF}. */
export function afterDue(n: number): Date {
  const intervalMs = parseWorkflowDuration(TEST_EVERY);
  return new Date(TEST_OCCURRENCE.getTime() + n * intervalMs + TEST_PHASE_MS + 1000);
}

/** A listing of `workflows` whose `deleted` reports no deleted workflow unless given. */
export function testListing(
  workflows: SchedulableWorkflow[],
  deleted: WorkflowSourceListing['deleted'] = () => null,
): WorkflowSourceListing {
  return { workflows, deleted };
}

export async function schedulerTestContext() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-scheduler-'));
  const lifetime = new AbortController();
  const wd = new HostWorkingDirectory({ cwd: directory });
  const coordinator = temporaryLocalCoordinator();
  const layers = createAreaLayers({ coordinator, files: wd, areas: DEFAULT_FILE_STORE_AREAS });
  const store = new FileWorkflowStore({ layers, signal: lifetime.signal });
  const schedulers: WorkflowScheduler[] = [];
  const requests: WorkflowExecutionRequest[] = [];
  // A runtime host without host frames: every workflow runs on its instance of the empty view.
  const host = fixedWorkflowRuntimeHost(createMockDBEngine());
  const leases = runtimeHostLeases(host);
  const workflows: SchedulableWorkflow[] = [
    {
      ref: TEST_REF,
      path: '@frames/test.workflows.json',
      resolved: WorkflowNode.of(
        TEST_DEFINITION,
        {
          ref: '@frames/test.workflows.json#rule',
          contextDocuments: [],
        },
        TEST_NODE_HOST,
      ),
    },
  ];
  const pool: WorkflowExecutorPool = {
    dispose: async () => {},
    execute: async (request) => {
      requests.push(request);
      const output = { entries: { seed: { value: requests.length } } };
      await request.onStepCompleted({ index: 0, output });
      return { workflowHash: 'test', completed: { outputs: [output] } };
    },
  };
  return {
    directory,
    lifetime,
    wd,
    store,
    coordinator,
    requests,
    workflows,
    pool,
    /** The lease methods of a source over the context's runtime host. */
    leases,
    position: async (ref = TEST_REF) => workflowStoreValue((await store.read([ref]))[0]!),
    create(overrides: Partial<WorkflowSchedulerOptions> = {}) {
      const scheduler = new WorkflowScheduler({
        commitWindowMs: 0,
        store,
        coordinator,
        pool,
        logger: SILENT_LOGGER,
        housekeeping: null,
        drain: null,
        source: {
          listWorkflows: async () => testListing(workflows),
          validate: async () => [],
          ...leases,
        },
        ...overrides,
      });
      schedulers.push(scheduler);
      return scheduler;
    },
    async dispose() {
      await Promise.all(schedulers.map((scheduler) => scheduler.dispose()));
      host[Symbol.dispose]();
      lifetime.abort();
      await fs.rm(directory, { recursive: true, force: true });
    },
  };
}

/**
 * Records finished spans until `dispose`. `attributes(name)` returns their
 * attributes in finish order; `finished(name)` returns the spans. Installs
 * AsyncLocalStorage-based context propagation.
 */
export function captureSpans() {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const exporter = new InMemorySpanExporter();
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
  );
  return {
    attributes: (name: string) =>
      exporter
        .getFinishedSpans()
        .filter((span) => span.name === name)
        .map((span) => span.attributes),
    finished: (name: string) => exporter.getFinishedSpans().filter((span) => span.name === name),
    dispose: () => {
      trace.disable();
      context.disable();
    },
  };
}
