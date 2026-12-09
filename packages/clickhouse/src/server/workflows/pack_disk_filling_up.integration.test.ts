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
  MINUTE,
  type ScenarioState,
  ScenarioHost,
} from './detection_scenario.ts';
import { expectPlannerRefusals } from './planner_coverage_setup.ts';

expectPlannerRefusals({
  'SELECT contains an unsupported aggregate or an ungrouped column': 1,
});

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * `FilesystemMainPathAvailableBytes` samples per replica, eight hours apart.
 * Both disks hold 1,000 bytes. `replica-a` keeps 900 bytes free. `replica-b`
 * is below 30% free and loses 90 bytes per day, which fills it in 1.6 days.
 */
const AVAILABLE = {
  'replica-a': [900, 900, 900],
  'replica-b': [200, 170, 140],
} as const;

test('clickhouse disk_filling_up estimates each replica from its own trend', async () => {
  const file = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/clickhouse/frames/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { workflows: Record<string, WorkflowDefinition> };
  const execute = file.workflows['disk_filling_up']!.execute;
  const dataset = await ctx.createDataset();
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          host_metrics: {
            table: {
              from: dataset.tableName('traces'),
              timestamp: 'Timestamp',
              with: {
                Host: 'ServiceName',
                MetricName: "SpanAttributes['metric']",
                MetricValue: 'toFloat64(SpanName)',
                event_time: 'Timestamp',
                FsAvailableBytes:
                  "argMaxIf(MetricValue, Timestamp, MetricName = 'FilesystemMainPathAvailableBytes')",
                FsTotalBytes:
                  "argMaxIf(MetricValue, Timestamp, MetricName = 'FilesystemMainPathTotalBytes')",
              },
            },
          },
        },
      },
    },
    { path: '@frames/disk_filling_up/index.frame.json' },
  );
  const view = await new FrameViews(async (ref) => {
    throw new Error(`Unexpected import ${ref}`);
  }, clickhouseViewDialect).view(document);
  using host = new ScenarioHost(
    ctx.engine,
    workflowHostOf({
      frameDocumentId: 'disk_filling_up',
      view,
      settings: { default_timerange: { from: 'now-1d' } },
    }),
  );
  try {
    const spans = Object.entries(AVAILABLE).flatMap(([replica, samples]) =>
      samples.flatMap((available, order): SyntheticSpan[] =>
        [
          ['FilesystemMainPathAvailableBytes', available] as const,
          ['FilesystemMainPathTotalBytes', 1000] as const,
        ].map(([metric, value]) => ({
          service: replica,
          name: String(value),
          kind: 'server',
          status: 'ok',
          startMs: T0 - DAY + HOUR + order * 8 * HOUR,
          durationMs: 1,
          attributes: { metric },
        })),
      ),
    );
    await dataset.ingest({ spans });
    const result = await runOccurrence({
      runtime: await occurrenceRuntime(host, scenarioDefinition('disk_filling_up', execute)),
      runId: 'disk_filling_up-0',
      window: {
        from: new Date(T0 - DAY).toISOString(),
        to: new Date(T0).toISOString(),
        interval_ms: DAY,
      },
      state: null satisfies ScenarioState,
    });
    expect(
      result.records
        .filter((record) => record.attributes['noemata.alert.transition'] === 'fired')
        .map((record) => [
          record.attributes['noemata.detection.group.Host'],
          record.attributes['noemata.alert.level'],
        ]),
    ).toEqual([['replica-b', 'warning']]);
  } finally {
    await dataset.dispose();
  }
});
