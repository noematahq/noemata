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
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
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

it('binds burn-rate parameters per template and preserves alert state when counts become invalid', async ({
  onTestFinished,
}) => {
  const dataset = await context.createDataset();
  const lifetime = new AbortController();
  const records: EffectEmitLogRecord[] = [];
  let emissions = 0;
  const workflowStore = await createWorkflowTestStore(lifetime.signal);
  const pool = new InProcessWorkflowExecutorPool({
    workspace: workflowWorkspace({}),
    host: fixedWorkflowRuntimeHost(context.engine),
    services: {
      log: () => {},
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
      emit: {
        available: true,
        send: (batch) => {
          emissions += 1;
          records.push(...materializeEmitBatch(batch).records.filter(isEmitLogRecord));
        },
      },
    },
  });
  try {
    const workspace = await createFrameFixture({
      '@frames/service.frame.json': {
        view: {
          tables: {
            traces: {
              table: {
                from: { query: { from: dataset.tableName('traces'), select: '*' } },
                timestamp: 'Timestamp',
                with: {
                  Good: {
                    counter: {
                      value: "if(StatusCode = 'Error', 100, 1)",
                      where: 'Duration <= 5 * 1000000',
                      temporality: 'delta',
                    },
                  },
                  Total: { counter: { value: '1', temporality: 'delta' } },
                  Latency: { sli: { good: 'Good', total: 'Total' } },
                },
              },
            },
          },
        },
      },
      '@frames/service/workflows.templates.json': {
        templates: {
          workflows: {
            latency: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: { objective: { type: 'number' } },
                  required: ['objective'],
                },
                template: {
                  execute: {
                    burn_rate: {
                      from: 'traces',
                      sli: 'Latency',
                      objective: { '@expr/get_context': 'objective' },
                      window: '1d',
                      group_by: 'ServiceName',
                      alert: { levels: { warning: 'value > 1' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '@frames/service/detectors.workflows.json': {
        workflows: {
          fast: {
            title: 'Fast',
            enabled: true,
            schedule: { every: '1m' },
            use: {
              ref: './workflows.templates.json#/workflow/latency',
              params: { objective: 90 },
            },
          },
          slow: {
            title: 'Slow',
            enabled: true,
            schedule: { every: '1m' },
            use: {
              ref: './workflows.templates.json#/workflow/latency',
              params: { objective: 40 },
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
    await dataset.ingest({
      spans: [5, 10].map((durationMs) => ({
        service: 'checkout',
        name: 'request',
        kind: 'server',
        status: 'ok',
        startMs: Date.parse('2026-09-07T12:04:59Z'),
        durationMs,
      })),
    });
    const execute = async (entry: (typeof entries)[number], minute: string) =>
      executeWorkflowTestRun({
        store: workflowStore,
        pool,
        runId: `${entry.name}-${minute}`,
        workflowRef: entry.ref,
        instance: workflowInstanceOf(entry.resolved, await hostViewInstance(store, entry.path)),
        trigger: { schedule: { occurrence: `2026-09-07T12:${minute}:00Z`, phaseMs: 0 } },
        window: {
          from: '2026-09-07T12:00:00Z',
          to: `2026-09-07T12:${minute}:00Z`,
          interval_ms: 60_000,
        },
        signal: lifetime.signal,
      });
    for (const entry of entries) {
      expect(await execute(entry, '05')).toEqual({ completed: {} });
    }
    expect(
      records
        .filter((record) => record.attributes['noemata.alert.transition'] === 'fired')
        .map((record) => ({
          workflow: record.workflowRef.split('#')[1],
          value: record.attributes['noemata.burn_rate.value'],
        })),
    ).toEqual([{ workflow: 'fast', value: 5 }]);
    const fast = entries.find((entry) => entry.name === 'fast')!;
    const position = async () => workflowStoreValue((await workflowStore.read([fast.ref]))[0]!);
    const before = (await position()).state;
    expect(before).not.toBeNull();
    await dataset.ingest({
      spans: [
        {
          service: 'checkout',
          name: 'invalid',
          kind: 'server',
          status: 'error',
          startMs: Date.parse('2026-09-07T12:05:59Z'),
          durationMs: 5,
        },
      ],
    });
    const beforeEmissions = emissions;
    expect(await execute(fast, '06')).toMatchObject({
      failed: { stepIndex: 0, message: expect.stringContaining('invalid counts') },
    });
    expect({ state: (await position()).state, emissions }).toEqual({
      state: before,
      emissions: beforeEmissions,
    });
  } finally {
    lifetime.abort();
    await pool.dispose();
    await dataset.dispose();
  }
});
