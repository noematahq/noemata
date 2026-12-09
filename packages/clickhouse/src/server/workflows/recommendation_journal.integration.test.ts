import { afterAll, beforeAll, expect, it } from 'vitest';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { testWorkflowView } from '@noemata/frames/shared/testing/workflow_view.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import { createWorkflowTestStore } from '@noemata/workflows/server/store/workflow_test_store.ts';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { executeWorkflowTestRun } from '@noemata/workflows/server/testing/execute_workflow_test_run.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import {
  fixedWorkflowRuntimeHost,
  workflowInstanceOf,
} from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../shared/testing/clickhouse_test_view_dialect.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

it('carries recommendation grace and recovery through journaled daily runs', async ({
  onTestFinished,
}) => {
  const dataset = await ctx.createDataset();
  const start = Date.UTC(2026, 0, 1);
  const dayMs = 86_400_000;
  await dataset.ingest({
    spans: [],
    logs: Array.from({ length: 10 }, (_, day) => ({
      service: 'candidate',
      severity: day === 8 ? ('INFO' as const) : ('ERROR' as const),
      body: 'Evaluation input',
      timestampMs: start + day * dayMs + 1000,
    })),
  });
  const definition: WorkflowDefinition = {
    enabled: true,
    title: 'Recommendation',
    schedule: { every: '1d' },
    execute: {
      threshold: {
        from: 'logs',
        group_by: 'ServiceName',
        value: 'toFloat64(countIf(SeverityNumber >= 17))',
        alert: { levels: { info: { above: 0 } }, for: 7, emit: { log: {} } },
        recommend: { title: { literal: 'Review' }, body: { literal: 'Investigate' } },
      },
    },
  };
  const ref = '@frames/recommendation.workflows.json#check';
  const view = await testWorkflowView(
    'recommendation',
    {
      '@frames/recommendation.frame.json': {
        view: {
          tables: {
            logs: { table: { from: dataset.tableName('logs'), timestamp: 'Timestamp' } },
          },
        },
      },
    },
    CLICKHOUSE_TEST_VIEW_DIALECT,
  );
  const lifetime = new AbortController();
  const store = await createWorkflowTestStore(lifetime.signal);
  const events: Array<{ day: number; kind: unknown }> = [];
  let day = 0;
  const pool = new InProcessWorkflowExecutorPool({
    workspace: workflowWorkspace({}),
    host: fixedWorkflowRuntimeHost(ctx.engine),
    services: {
      log: () => {},
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,

      emit: {
        send: (batch) => {
          const materialized = materializeEmitBatch(batch);
          expect(materialized.failures).toEqual([]);
          events.push(
            ...materialized.records
              .filter((record) => record.signal === 'log')
              .map((record) => ({
                day,
                kind: record.attributes['noemata.alert.transition'],
              })),
          );
        },
        available: true,
      },
    },
  });
  onTestFinished(async () => {
    lifetime.abort();
    await pool.dispose();
  });
  const statuses = [];
  for (; day < 10; day++) {
    const from = new Date(start + day * dayMs).toISOString();
    const to = new Date(start + (day + 1) * dayMs).toISOString();
    statuses.push(
      await executeWorkflowTestRun({
        store,
        pool,
        runId: `day-${day}`,
        workflowRef: ref,
        // Each day resolves the workflow again, so the nodes of an earlier
        // day carry nothing to a later one: the journal does.
        instance: workflowInstanceOf(
          WorkflowNode.of(definition, { ref, contextDocuments: [] }, TEST_NODE_HOST),
          view,
        ),
        trigger: { schedule: { occurrence: to, phaseMs: 0 } },
        window: { from, to, interval_ms: dayMs },
        signal: lifetime.signal,
      }),
    );
  }
  expect(statuses).toEqual(Array.from({ length: 10 }, () => ({ completed: {} })));
  expect(events).toEqual([
    { day: 6, kind: 'fired' },
    { day: 8, kind: 'resolved' },
  ]);
});
