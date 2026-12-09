import { afterAll, beforeAll, expect, it } from 'vitest';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { EffectEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { executeWorkflowTestRun } from '@noemata/workflows/server/testing/execute_workflow_test_run.ts';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { createWorkflowTestStore } from '@noemata/workflows/server/store/workflow_test_store.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import {
  fixedWorkflowRuntimeHost,
  hostViewInstance,
  workflowInstanceOf,
} from '@noemata/frames/shared/testing/workflow_instance.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../shared/testing/clickhouse_test_view_dialect.ts';

let context: FramesIntegrationContext;
beforeAll(async () => {
  context = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await context?.dispose();
});

it('runs configured templates against their source view with bound SQL inputs and independent state', async ({
  onTestFinished,
}) => {
  const dataset = await context.createDataset();
  const lifetime = new AbortController();
  const records: EffectEmitLogRecord[] = [];
  const workflowStore = await createWorkflowTestStore(lifetime.signal);
  const pool = new InProcessWorkflowExecutorPool({
    workspace: workflowWorkspace({}),
    host: fixedWorkflowRuntimeHost(context.engine),
    services: {
      log: () => {},
      emit: {
        send: (batch) =>
          records.push(...materializeEmitBatch(batch).records.filter(isEmitLogRecord)),
        available: true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
  });
  try {
    await dataset.ingest({
      spans: ['checkout', "staging' OR 1=1 --"].flatMap((service) =>
        Array.from({ length: 3 }, (_, index) => ({
          service,
          name: `request-${index}`,
          kind: 'server' as const,
          status: 'ok' as const,
          startMs: Date.parse('2026-09-07T12:02:00Z') + index * 1000,
          durationMs: 5,
        })),
      ),
    });
    const traces = {
      view: {
        tables: {
          traces: { table: { from: dataset.tableName('traces'), timestamp: 'Timestamp' } },
        },
      },
    };
    const workspace = await createFrameFixture({
      // The template's frame; a workflow that uses the template reads its own frame's view.
      '@frames/source.frame.json': traces,
      '@frames/team.frame.json': traces,
      '@frames/source/workflows.templates.json': {
        templates: {
          workflows: {
            requests: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: {
                    service_name: { type: 'string' },
                    threshold: { type: 'number' },
                    result_limit: { type: 'number', minimum: 1 },
                  },
                  required: ['service_name', 'threshold', 'result_limit'],
                  additionalProperties: false,
                },
                template: {
                  execute: {
                    threshold: {
                      from: 'traces',
                      where: 'ServiceName = {service_name:String}',
                      group_by: 'ServiceName',
                      value: 'count()',
                      limit: { '@expr/get_context': 'result_limit' },
                      alert: {
                        levels: {
                          warning: { above: { '@expr/get_context': 'threshold' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '@frames/team/monitoring.workflows.json': {
        workflows: {
          checkout: {
            title: 'Checkout',
            enabled: true,
            schedule: { every: '1m', window: '5m' },
            use: {
              ref: '../source/workflows.templates.json#/workflow/requests',
              params: { service_name: 'checkout', threshold: 2, result_limit: 1 },
            },
          },
          staging: {
            title: 'Staging',
            enabled: true,
            schedule: { every: '5m' },
            use: {
              ref: '../source/workflows.templates.json#/workflow/requests',
              params: {
                service_name: "staging' OR 1=1 --",
                threshold: 1,
                result_limit: 1,
              },
            },
          },
        },
      },
    });
    const store = workspace.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
    onTestFinished(() => store.dispose());
    const { entries, errors } = await store.listWorkflows();
    expect([...errors.entries()]).toEqual([]);
    expect(entries).toHaveLength(2);
    // A later workflow must not inherit the completed first workflow's alert state.
    for (const entry of entries) {
      const view = await hostViewInstance(store, entry.path);
      expect(view.route?.fileFrame.frameDocumentId).toBe('team');
      const status = await executeWorkflowTestRun({
        store: workflowStore,
        pool,
        runId: `template-${entry.name}`,
        workflowRef: entry.ref,
        instance: workflowInstanceOf(entry.resolved, view),
        trigger: { schedule: { occurrence: '2026-09-07T12:05:00Z', phaseMs: 0 } },
        window: { from: '2026-09-07T12:00:00Z', to: '2026-09-07T12:05:00Z', interval_ms: 60_000 },
        signal: lifetime.signal,
      });
      expect(status).toEqual({ completed: {} });
    }
    expect(
      records.map((record) => ({
        workflow: record.workflowRef.split('#')[1],
        kind: record.attributes['noemata.alert.transition'],
        value: record.attributes['noemata.threshold.value'],
      })),
    ).toEqual([
      { workflow: 'checkout', kind: 'fired', value: 3 },
      { workflow: 'staging', kind: 'fired', value: 3 },
    ]);
  } finally {
    lifetime.abort();
    await pool.dispose();
    await dataset.dispose();
  }
});
