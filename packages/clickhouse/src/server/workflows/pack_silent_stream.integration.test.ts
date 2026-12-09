import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { coreWorkflowsHost } from './core_workflows_view.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  T0,
  type ScenarioState,
} from './detection_scenario.ts';

const root = new URL('../../../../../packages/integrations/noemata/frames/', import.meta.url);
let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

it.for([
  'zero',
  'gap',
  'failed',
  'unknown',
  'manual',
  'disabled',
  'removed',
  'steps',
  'unscheduled',
  'disable_after_open',
  'remove_after_open',
] as const)('requires seven daily observations for %s evaluations', async (mode) => {
  const detectors = JSON.parse(readFileSync(new URL('detectors.workflows.json', root), 'utf8')) as {
    workflows: { workflow_silent_stream: { execute: WorkflowExecute } };
  };
  const dataset = await ctx.createDataset();
  using host = await coreWorkflowsHost(ctx, dataset, {});
  const definition = scenarioDefinition(
    `silent-${mode}`,
    detectors.workflows.workflow_silent_stream.execute,
  );
  let state: ScenarioState = null;
  const events: Array<{ day: number; kind: unknown }> = [];
  try {
    for (let day = 0; day < 15; day++) {
      const from = T0 + day * 86_400_000;
      if (mode !== 'gap' || day !== 3) {
        await dataset.ingest({
          spans: [],
          logs: [
            {
              service: 'noemata-server',
              severity: 'INFO',
              body: 'Run finished',
              eventName: 'noemata.workflow.run',
              scope: { name: 'noemata.workflows' },
              timestampMs: from + 1000,
              attributes: {
                'noemata.workflow.ref': 'candidate',
                'run.trigger': mode === 'manual' ? 'manual' : 'schedule',
                'run.outcome': mode === 'failed' && day === 3 ? 'failed' : 'completed',
                ...(mode === 'unknown' || (mode === 'failed' && day === 3)
                  ? {}
                  : { 'run.evaluated_rows': mode === 'zero' && day === 7 ? '1' : '0' }),
              },
            },
          ],
        });
      }
      const result = await runOccurrence({
        workspace: workflowWorkspace({
          listWorkflows: async () => ({
            entries:
              mode === 'removed' || (mode === 'remove_after_open' && day >= 7)
                ? []
                : [
                    {
                      ref: 'candidate',
                      name: 'candidate',
                      path: '@frames/candidate.workflows.json',
                      local: false,
                      fileFrame: null,
                      contextDocuments: [],
                      resolved: WorkflowNode.of(
                        {
                          title: 'Candidate',
                          enabled:
                            mode !== 'disabled' && !(mode === 'disable_after_open' && day >= 7),
                          schedule: mode === 'unscheduled' ? false : { every: '1d' },
                          execute:
                            mode === 'steps'
                              ? { steps: [{ '@expr/literal': 0 }] }
                              : { threshold: { from: 'logs', value: 'count()' } },
                        },
                        { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
                        TEST_NODE_HOST,
                      ),
                    },
                  ],
            errors: new Map(),
          }),
        }),
        runtime: await occurrenceRuntime(host, definition),
        runId: `${mode}-${day}`,
        state,
        window: {
          from: new Date(from).toISOString(),
          to: new Date(from + 86_400_000).toISOString(),
          interval_ms: 86_400_000,
        },
      });
      state = result.state;
      events.push(
        ...result.records.map((record) => ({
          day,
          kind: record.attributes['noemata.alert.transition'],
        })),
      );
    }
    expect(events).toEqual(
      mode === 'zero'
        ? [
            { day: 6, kind: 'fired' },
            { day: 7, kind: 'resolved' },
            { day: 14, kind: 'fired' },
          ]
        : mode === 'disable_after_open' || mode === 'remove_after_open'
          ? [
              { day: 6, kind: 'fired' },
              { day: 7, kind: 'resolved' },
            ]
          : mode === 'gap' || mode === 'failed'
            ? [{ day: 10, kind: 'fired' }]
            : [],
    );
  } finally {
    await dataset.dispose();
  }
});
