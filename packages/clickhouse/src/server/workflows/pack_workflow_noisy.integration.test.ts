import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type {
  FramesIntegrationContext,
  SyntheticLog,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { coreWorkflowsHost } from './core_workflows_view.ts';
import { runOccurrence, occurrenceRuntime, scenarioDefinition, T0 } from './detection_scenario.ts';

const root = new URL('../../../../../packages/integrations/noemata/frames/', import.meta.url);
const dayMs = 86_400_000;
let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

/** Creates `count` threshold records for workflow `ref`, optionally adding an alert transition. */
function detections(ref: string, count: number, transition: string | null): SyntheticLog[] {
  return Array.from({ length: count }, (_, index) => ({
    service: 'noemata-server',
    severity: 'INFO',
    eventName: 'noemata.detection.threshold',
    scope: { name: 'noemata.workflows', attributes: { 'noemata.workflow.ref': ref } },
    body: 'Detection',
    timestampMs: T0 + 60_000 + index,
    attributes: {
      'noemata.detection.kind': 'threshold',
      'noemata.event.id': `${ref}-${index}`,
      ...(transition !== null && { 'noemata.alert.transition': transition }),
    },
  }));
}

it('fires workflow_noisy above 50 alert transitions per workflow', async () => {
  const detectors = JSON.parse(readFileSync(new URL('detectors.workflows.json', root), 'utf8')) as {
    workflows: { workflow_noisy: { execute: WorkflowExecute } };
  };
  const dataset = await ctx.createDataset();
  using host = await coreWorkflowsHost(ctx, dataset, {});
  try {
    await dataset.ingest({
      spans: [],
      logs: [
        ...detections('noisy', 51, 'fired'),
        ...detections('quiet', 50, 'resolved'),
        ...detections('untransitioned', 60, null),
      ],
    });
    const result = await runOccurrence({
      runtime: await occurrenceRuntime(
        host,
        scenarioDefinition('noisy', detectors.workflows.workflow_noisy.execute),
      ),
      runId: 'noisy-0',
      state: null,
      window: {
        from: new Date(T0).toISOString(),
        to: new Date(T0 + dayMs).toISOString(),
        interval_ms: dayMs,
      },
    });
    expect(
      result.records.map((record) => ({
        workflow: record.attributes['noemata.detection.group.WorkflowRef'],
        kind: record.attributes['noemata.alert.transition'],
        value: record.attributes['noemata.threshold.value'],
      })),
    ).toEqual([{ workflow: 'noisy', kind: 'fired', value: 51 }]);
  } finally {
    await dataset.dispose();
  }
});
