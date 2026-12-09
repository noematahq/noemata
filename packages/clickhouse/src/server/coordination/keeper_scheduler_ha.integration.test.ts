import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testListing } from '@noemata/workflows/server/scheduler/scheduler_test_context.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { EffectLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { scheduledRunId } from '@noemata/workflows/server/scheduler/workflow_run_dispatcher.ts';
import { occurrenceDue, schedulePhase } from '@noemata/workflows/server/scheduler/schedule_math.ts';
import {
  runtimeHostLeases,
  WorkflowScheduler,
} from '@noemata/workflows/server/scheduler/workflow_scheduler.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { fixedWorkflowRuntimeHost } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { probeKeeperMap } from '../../shared/testing/keeper_map_probe.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import { KeeperMapCoordinator } from './keeper_map_coordinator.ts';

// Two scheduler instances against one live Keeper: the run lease, held
// through Keeper, must make dispatch exactly-once across processes, with the
// shared journal's create-only record as the last resort only. Everything
// here is the production wiring except the DB engine (the workflow is
// literal-only, so a mock suffices) and the clock.

const OCCURRENCE = new Date('2026-08-20T12:05:00Z');
const REF = '@frames/ha.workflows.json#rule';
const SCHEDULE: ResolvedWorkflowSchedule = { every: '5m' };
/** One second after the occurrence falls due for the rule, phase included. */
const NOW = new Date(occurrenceDue(OCCURRENCE, schedulePhase(SCHEDULE, REF)).getTime() + 1000);

const DEFINITION = WorkflowNode.of(
  {
    enabled: true,
    title: 'HA race rule',
    schedule: SCHEDULE,
    execute: {
      steps: [
        { '@expr/data_table': { '@expr/literal': [{ value: 1 }] } },
        { '@expr/log': { message: 'dispatched' } },
      ],
    },
  },
  { ref: '@frames/ha.workflows.json#rule', contextDocuments: [] },
  TEST_NODE_HOST,
);

let client: ClickHouseClientLike;
let root: string;
let wd: HostWorkingDirectory;
const lifetime = new AbortController();

beforeAll(async () => {
  client = createTestClient();
  root = await mkdtemp(join(tmpdir(), 'wf-ha-'));
  wd = new HostWorkingDirectory({ cwd: root });
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
  await rm(root, { recursive: true, force: true });
});

function makeInstance(coordinator: KeeperMapCoordinator, holder: string, logs: EffectLogRecord[]) {
  // The workflows file has no host frame, so the workflow runs on the host's instance of the empty view.
  const host = fixedWorkflowRuntimeHost(createMockDBEngine());
  return new WorkflowScheduler({
    commitWindowMs: 0,
    source: {
      listWorkflows: async () =>
        testListing([
          {
            ref: REF,
            path: '@frames/ha.workflows.json',
            resolved: DEFINITION,
          },
        ]),
      validate: async () => [],
      ...runtimeHostLeases(host),
    },
    store: new FileWorkflowStore({
      layers: createAreaLayers({ coordinator, files: wd, areas: DEFAULT_FILE_STORE_AREAS }),
      signal: lifetime.signal,
    }),
    pool: new InProcessWorkflowExecutorPool({
      workspace: workflowWorkspace({}),
      host,
      services: {
        log: (record) => {
          logs.push(record);
        },
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    }),
    coordinator,
    logger: SILENT_LOGGER,
    holder,
    housekeeping: null,
    drain: null,
  });
}

describe('scheduler HA over live KeeperMap', () => {
  it('two instances racing one occurrence dispatch it exactly once', async (ctx) => {
    const prefix = uniqueTestPrefix('kha');
    if (!(await probeKeeperMap(client, prefix))) {
      ctx.skip();
      return;
    }

    // `ensureSchema` creates the table; drop it on every exit, so a red
    // assertion leaves no rows or znodes behind on a shared instance.
    try {
      // Two coordinator objects over the same table — the real topology: each
      // instance builds its own from its own channel; Keeper is the shared truth.
      const a = new KeeperMapCoordinator({ client, prefix, database: 'default' });
      const b = new KeeperMapCoordinator({ client, prefix, database: 'default' });
      await a.ensureSchema(lifetime.signal);
      const logs: EffectLogRecord[] = [];
      const first = makeInstance(a, 'instance-a', logs);
      const second = makeInstance(b, 'instance-b', logs);
      try {
        await Promise.all([first.tick(NOW), second.tick(NOW)]);
        await Promise.all([first.idle(), second.idle()]);
      } finally {
        await Promise.all([first.dispose(), second.dispose()]);
      }

      const runId = scheduledRunId(REF, OCCURRENCE);
      const store = new FileWorkflowStore({
        layers: createAreaLayers({ coordinator: b, files: wd, areas: DEFAULT_FILE_STORE_AREAS }),
        signal: lifetime.signal,
      });
      expect(await store.read([REF])).toMatchObject([
        { success: { lastAttempted: OCCURRENCE.toISOString() } },
      ]);
      // One execution, not two: the log effect fired exactly once.
      expect(logs.map((record) => record.runId)).toEqual([runId]);
      // The run's lease was handed back when it settled, so a zero-retention
      // sweep reclaims its row.
      expect(await b.sweep(0, null)).toBeGreaterThanOrEqual(1);
    } finally {
      await client.command({
        query: `DROP TABLE IF EXISTS default.${prefix}_coordination SYNC`,
      });
    }
  });
});
