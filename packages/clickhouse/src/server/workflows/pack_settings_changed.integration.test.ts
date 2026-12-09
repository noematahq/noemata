import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import type {
  FramesIntegrationContext,
  SyntheticSpan,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { workflowHostOf } from '@noemata/frames/shared/testing/workflow_view.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { clickhouseViewDialect } from '../../shared/db/query_compiler/lower_measures.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  T0,
  occurrenceWindow,
  type ScenarioState,
  ScenarioHost,
} from './detection_scenario.ts';
import { expectPlannerRefusals } from './planner_coverage_setup.ts';

expectPlannerRefusals({});

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

/**
 * The `max_server_memory_usage` each replica reports in each occurrence. The
 * replicas report different values, as on ClickHouse Cloud, and only
 * `replica-b` changes its value, in the last occurrence.
 */
const OCCURRENCES = [
  { 'replica-a': '100', 'replica-b': '200' },
  { 'replica-a': '100', 'replica-b': '200' },
  { 'replica-a': '100', 'replica-b': '300' },
] as const;

test('clickhouse settings_changed tracks each replica and records only the replica whose settings change', async () => {
  const file = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/clickhouse/frames/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { workflows: Record<string, WorkflowDefinition> };
  const execute = file.workflows['settings_changed']!.execute;
  const dataset = await ctx.createDataset();
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          host_server_settings: {
            table: {
              from: dataset.tableName('traces'),
              timestamp: 'Timestamp',
              with: {
                Host: 'ServiceName',
                SettingName: "'max_server_memory_usage'",
                SettingValue: 'SpanName',
                IsChanged: 'true',
              },
            },
          },
        },
      },
    },
    { path: '@frames/settings_changed/index.frame.json' },
  );
  const view = await new FrameViews(async (ref) => {
    throw new Error(`Unexpected import ${ref}`);
  }, clickhouseViewDialect).view(document);
  using host = new ScenarioHost(
    ctx.engine,
    workflowHostOf({
      frameDocumentId: 'settings_changed',
      view,
      settings: { default_timerange: { from: 'now-1d' } },
    }),
  );
  let state: ScenarioState = null;
  const changed: unknown[][] = [];
  try {
    for (const [index, settings] of OCCURRENCES.entries()) {
      const spans = Object.entries(settings).map(([replica, value], order): SyntheticSpan => ({
        service: replica,
        name: value,
        kind: 'server',
        status: 'ok',
        startMs: T0 + index * 60_000 + 1000 * (order + 1),
        durationMs: 1,
      }));
      await dataset.ingest({ spans });
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(host, scenarioDefinition('settings_changed', execute)),
        runId: `settings_changed-${index}`,
        window: occurrenceWindow(index + 1),
        state,
      });
      state = result.state;
      changed.push(
        result.records
          .filter((record) => record.attributes['noemata.detection.kind'] !== undefined)
          .map((record) => record.attributes['noemata.detection.group.Server']),
      );
    }
    expect(changed).toEqual([[], [], ['replica-b']]);
  } finally {
    await dataset.dispose();
  }
});
