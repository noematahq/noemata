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
 * The versions reporting traces in each occurrence, in the order of their
 * last span. Two builds run side by side, and the last one to report differs
 * between the first two occurrences. The last occurrence adds a third build.
 */
const OCCURRENCES = [
  ['1.0.0', '1.1.0'],
  ['1.1.0', '1.0.0'],
  ['1.1.0'],
  ['1.1.0', '1.2.0'],
] as const;

test('noemata server_version_changed records a version once and nothing while two builds keep reporting', async () => {
  const file = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/noemata/frames/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { workflows: Record<string, WorkflowDefinition> };
  const execute = file.workflows['server_version_changed']!.execute;
  const dataset = await ctx.createDataset();
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          traces: {
            table: {
              from: dataset.tableName('traces'),
              timestamp: 'Timestamp',
              with: {
                DeploymentEnvironment: "'production'",
                ServiceVersion: 'SpanName',
              },
            },
          },
        },
      },
    },
    { path: '@frames/server_version_changed/index.frame.json' },
  );
  const view = await new FrameViews(async (ref) => {
    throw new Error(`Unexpected import ${ref}`);
  }, clickhouseViewDialect).view(document);
  using host = new ScenarioHost(
    ctx.engine,
    workflowHostOf({
      frameDocumentId: 'server_version_changed',
      view,
      settings: { default_timerange: { from: 'now-1d' } },
    }),
  );
  let state: ScenarioState = null;
  const changes: unknown[][] = [];
  try {
    for (const [index, versions] of OCCURRENCES.entries()) {
      const spans = versions.map((version, order): SyntheticSpan => ({
        service: 'noemata-server',
        name: version,
        kind: 'server',
        status: 'ok',
        startMs: T0 + index * 60_000 + 1000 * (order + 1),
        durationMs: 1,
      }));
      await dataset.ingest({ spans });
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(
          host,
          scenarioDefinition('server_version_changed', execute),
        ),
        runId: `server_version_changed-${index}`,
        window: occurrenceWindow(index + 1),
        state,
      });
      state = result.state;
      changes.push(
        result.records
          .filter((record) => record.attributes['noemata.detection.kind'] !== undefined)
          .map((record) => record.attributes['noemata.appears.to']),
      );
    }
    expect(changes).toEqual([[], [], [], ['1.2.0']]);
  } finally {
    await dataset.dispose();
  }
});
