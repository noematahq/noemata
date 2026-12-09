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

/** Reads the `execute` of a rule in the ClickHouse pack's detectors file. */
function packRule(name: string): WorkflowDefinition['execute'] {
  const file = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/clickhouse/frames/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { workflows: Record<string, WorkflowDefinition> };
  return file.workflows[name]!.execute;
}

/** One span per row of a per-replica state table: the replica and a reading. */
function stateSpans(
  rows: readonly (readonly [replica: string, reading: string])[],
): SyntheticSpan[] {
  return rows.map(([replica, reading], order) => ({
    service: replica,
    name: reading,
    kind: 'server',
    status: 'ok',
    startMs: T0 + 1000 * (order + 1),
    durationMs: 1,
  }));
}

/** Runs one occurrence of `name` over `table` backed by spans and returns its fired alerts. */
async function firedAlerts(options: {
  name: string;
  table: string;
  scalars: Record<string, string>;
  spans: SyntheticSpan[];
}): Promise<Record<string, unknown>[]> {
  const dataset = await ctx.createDataset();
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          [options.table]: {
            table: {
              from: dataset.tableName('traces'),
              timestamp: 'Timestamp',
              with: { Host: 'ServiceName', ...options.scalars },
            },
          },
        },
      },
    },
    { path: `@frames/${options.name}/index.frame.json` },
  );
  const view = await new FrameViews(async (ref) => {
    throw new Error(`Unexpected import ${ref}`);
  }, clickhouseViewDialect).view(document);
  using host = new ScenarioHost(
    ctx.engine,
    workflowHostOf({
      frameDocumentId: options.name,
      view,
      settings: { default_timerange: { from: 'now-1d' } },
    }),
  );
  try {
    await dataset.ingest({ spans: options.spans });
    const result = await runOccurrence({
      runtime: await occurrenceRuntime(
        host,
        scenarioDefinition(options.name, packRule(options.name)),
      ),
      runId: `${options.name}-0`,
      window: occurrenceWindow(1),
      state: null satisfies ScenarioState,
    });
    return result.records
      .filter((record) => record.attributes['noemata.alert.transition'] === 'fired')
      .map((record) => record.attributes);
  } finally {
    await dataset.dispose();
  }
}

test('clickhouse disk_free alerts for the replica whose disk is low when replicas name their disks alike', async () => {
  const alerts = await firedAlerts({
    name: 'disk_free',
    table: 'disks',
    scalars: { DiskName: "'default'", FreeRatio: 'toFloat64(SpanName)' },
    spans: stateSpans([
      ['replica-a', '0.5'],
      ['replica-b', '0.1'],
    ]),
  });
  expect(
    alerts.map((attributes) => [
      attributes['noemata.detection.group.Host'],
      attributes['noemata.detection.group.DiskName'],
      attributes['noemata.alert.level'],
      attributes['noemata.threshold.value'],
    ]),
  ).toEqual([['replica-b', 'default', 'warning', 0.1]]);
});

test('clickhouse detached_parts counts the detached parts of a table on every replica', async () => {
  const alerts = await firedAlerts({
    name: 'detached_parts',
    table: 'detached_parts',
    scalars: { Database: "'db'", Table: "'events'", DetachedPartCount: 'count()' },
    spans: stateSpans([
      ['replica-a', 'all_1_1_0'],
      ['replica-b', 'all_2_2_0'],
      ['replica-b', 'all_3_3_0'],
    ]),
  });
  expect(
    alerts.map((attributes) => [
      attributes['noemata.detection.group.Database'],
      attributes['noemata.detection.group.Table'],
      attributes['noemata.threshold.value'],
    ]),
  ).toEqual([['db', 'events', 3]]);
});
