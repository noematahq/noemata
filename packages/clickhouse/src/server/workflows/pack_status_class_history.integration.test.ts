import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  tracesHost,
  T0,
} from './detection_scenario.ts';
import type { ScenarioState } from './detection_scenario.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

it('remembers a returning status class for thirty days since its last sighting', async () => {
  const detectors = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/opentelemetry/frames/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    workflows: { new_status_class: { execute: WorkflowExecute } };
  };
  const authored = detectors.workflows.new_status_class.execute;
  if (!('appears' in authored)) {
    throw new Error('Expected an appearance detector');
  }
  const execute: WorkflowExecute = {
    appears: {
      ...authored.appears,
      // The scenario advances in days; retain sliced seeding without thousands of quarter-hour queries.
      initialization: { max_source_range: '1d' },
      from: {
        from: 'traces',
        select: ['*', { as: { IsEntrySpan: '1', ResponseStatusClass: 'SpanName' } }],
      },
    },
  };
  const dataset = await ctx.createDataset();
  using host = await tracesHost(ctx, dataset, 'status-class-history');
  const definition = scenarioDefinition('status-class-history', execute);
  let state: ScenarioState = null;
  const transitions: Array<{ day: number; event: string; instance: unknown }> = [];
  try {
    for (let day = 0; day <= 61; day++) {
      const from = T0 + day * 86_400_000;
      if (day === 0 || day === 29 || day === 61) {
        await dataset.ingest({
          spans: [
            {
              service: 'api',
              name: '5xx',
              kind: 'server',
              startMs: from + 1000,
              durationMs: 5,
              status: 'error',
            },
          ],
        });
      }
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(host, definition),
        runId: `status-class-${day}`,
        window: {
          from: new Date(from).toISOString(),
          to: new Date(from + 86_400_000).toISOString(),
          interval_ms: 86_400_000,
        },
        state,
      });
      state = result.state;
      transitions.push(
        ...result.records.map((record) => ({
          day,
          event: record.eventName,
          instance: record.attributes['noemata.detection.instance'],
        })),
      );
    }
    expect(transitions).toEqual([
      {
        day: 61,
        event: 'noemata.detection.appears',
        instance: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
  } finally {
    await dataset.dispose();
  }
});
