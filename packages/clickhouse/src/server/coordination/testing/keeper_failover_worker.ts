import { createClient } from '@clickhouse/client';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { FileStoreWorkingDirectory } from '@noemata/cwd/file_store';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
import {
  dispatchCandidate,
  WorkflowRunDispatcher,
} from '@noemata/workflows/server/scheduler/workflow_run_dispatcher.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { fixedWorkflowRuntimeHost } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { ClickHouseFileStoreClient } from '../../fs/create_clickhouse_file_store_client.ts';
import { KeeperMapCoordinator } from '../keeper_map_coordinator.ts';

const [url, prefix, mode] = process.argv.slice(2);
if (!url || !prefix || !['seed', 'next', 'hold'].includes(mode)) {
  throw new Error('Expected URL, prefix, and seed/next/hold mode');
}
const lifetime = new AbortController();
process.once('SIGTERM', () => lifetime.abort());
process.once('disconnect', () => lifetime.abort());
const client = createClient({ url, request_timeout: 10_000 });
const coordinator = new KeeperMapCoordinator({ client, prefix, database: 'default' });
const fileStore = new ClickHouseFileStoreClient({
  client,
  prefix,
  database: 'default',
  username: 'acceptance',
  encryption: null,
  coordination: coordinator,
  areas: DEFAULT_FILE_STORE_AREAS,
});
const wd = new FileStoreWorkingDirectory({
  fileStore,
});
const store = new FileWorkflowStore({
  layers: createAreaLayers({ coordinator, files: wd, areas: DEFAULT_FILE_STORE_AREAS }),
  signal: lifetime.signal,
});
const ref = '@frames/failover.workflows.json#rule';
const definition: WorkflowDefinition = {
  enabled: true,
  title: 'Failover',
  schedule: { every: '5m' },
  execute: {
    steps: [
      { '@expr/data_table': { '@expr/literal': [{ value: 1 }] } },
      { '@expr/log': { message: 'new occurrence completed' } },
      { '@expr/set_workflow_state': 'seed' },
    ],
  },
};
const send = (message: object) => process.send?.(message);
const read = async () => workflowStoreValue((await store.read([ref]))[0]!);
const waitForAbort = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener('abort', () => resolve(), { once: true });
    }
  });
const host = fixedWorkflowRuntimeHost(createMockDBEngine());
const pool = new InProcessWorkflowExecutorPool({
  workspace: workflowWorkspace({}),
  host,
  services: {
    log: (record) => {
      send({ emitted: { runId: record.runId } });
    },
    emit: { send: () => {}, available: true },
    http: unavailableHTTPService,
    agentSessions: unavailableAgentSessionService,
    commands: unavailableCommandRunner,
  },
});
let executions = 0;
const scheduler = new WorkflowRunDispatcher({
  store,
  coordinator,
  logger: SILENT_LOGGER,
  holder: `worker-${process.pid}`,
  capacity: 1,
  commitWindowMs: 0,
  signal: lifetime.signal,
  leaseTTLMs: 1500,
  heartbeatMs: 300,
  onContinuation: () => {},
  leaseBuilt: (definition, files) => host.leaseBuilt(definition, files),
  pool: {
    dispose: () => pool.dispose(),
    execute: async (request) => {
      executions++;
      if (mode === 'seed' || mode === 'hold') {
        await request.onStepCompleted({ index: 0, output: { value: 'uncommitted' } });
        await request.onProgress({ value: 'uncommitted progress' });
        send({
          running: {
            position: await read(),
            state: request.state,
            completed: request.completed.length,
            pid: process.pid,
          },
        });
        await waitForAbort(request.signal);
        send({ lease_lost: {} });
        return { workflowHash: 'acceptance', aborted: { outputs: [] } };
      }
      send({ executing: { completed: request.completed.length, state: request.state } });
      return pool.execute(request);
    },
  },
});
try {
  await coordinator.ensureSchema(lifetime.signal);
  await fileStore.ensureSchema();
  if (mode === 'seed') {
    const position = workflowStoreValue(
      (
        await store.admit([
          { position: await read(), occurrence: '2026-09-10T12:00:00.000Z', version: 1 },
        ])
      )[0]!,
    );
    workflowStoreValue(
      (
        await store.commit([
          {
            position,
            signal: lifetime.signal,
            state: { entries: { seed: { value: 42 } } },
            continuation: null,
            catchUpFrom: null,
          },
        ])
      )[0]!,
    );
  }
  const current = await read();
  const previous = Date.parse(current.lastAttempted!);
  const resolved = WorkflowNode.of(
    definition,
    {
      ref: '@frames/failover.workflows.json#rule',
      contextDocuments: [],
    },
    TEST_NODE_HOST,
  );
  const offer = async (occurrence: number) =>
    scheduler.offer([
      dispatchCandidate({
        workflow: { ref, path: '@frames/failover.workflows.json', resolved },
        occurrence: new Date(occurrence),
        phaseMs: 0,
        window: {
          interval_ms: 300000,
          from: new Date(occurrence - 300000).toISOString(),
          to: new Date(occurrence).toISOString(),
        },
        lease: await host.lease(resolved, '@frames/failover.workflows.json'),
        position: await read(),
      }),
    ]);
  await offer(previous);
  await scheduler.idle();
  send({ skipped: { executions } });
  await offer(previous + 300000);
  await scheduler.idle();
  if (mode === 'next') {
    const position = await read();
    send({ finished: { position, saved: workflowStoreValue((await store.load([position]))[0]!) } });
  }
} finally {
  await scheduler.dispose();
  lifetime.abort();
  await pool.dispose();
  host[Symbol.dispose]();
  await client.close();
  process.disconnect?.();
}
