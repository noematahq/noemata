import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import type {
  DetectionAppears,
  DetectionDisappears,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { clickhouseViewDialect } from '../../shared/db/query_compiler/lower_measures.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  T0,
  type ScenarioState,
  ScenarioHost,
} from './detection_scenario.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

it.for(['new_collector', 'collector_gone'] as const)(
  '%s distinguishes hosts sharing a workspace label',
  async (rule) => {
    const detectors = JSON.parse(
      readFileSync(
        new URL(
          '../../../../../packages/integrations/otel_collector/frames/detectors.workflows.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      workflows: {
        new_collector: { execute: { appears: DetectionAppears } };
        collector_gone: { execute: { disappears: DetectionDisappears } };
      };
    };
    const dataset = await ctx.createDataset();
    const document = documentFromDefinition(
      frameDocumentKind,
      {
        view: {
          tables: {
            [rule === 'new_collector' ? 'metrics_gauge' : 'metrics_sum']: {
              table: {
                from: dataset.tableName('traces'),
                timestamp: 'Timestamp',
                with: {
                  HostName: 'ServiceName',
                  CollectorInstance: "'main'",
                  MetricName: "'otelcol_process_memory_rss'",
                },
              },
            },
          },
        },
      },
      { path: `@frames/${rule}/index.frame.json` },
    );
    const view = await new FrameViews(async (ref) => {
      throw new Error(`Unexpected import: ${ref}`);
    }, clickhouseViewDialect).view(document);
    using host = new ScenarioHost(ctx.engine, unroutedInstance(view.parameterize(UNSCOPED)));
    const authored = detectors.workflows[rule].execute;
    // One seed query over the 7 to 14 days of history; the default seeds in 15-minute batches.
    const initialization = { batch: false } as const;
    const execute: WorkflowExecute =
      'appears' in authored
        ? { appears: { ...authored.appears, initialization } }
        : { disappears: { ...authored.disappears, initialization } };
    const definition = scenarioDefinition(rule, execute);
    let state: ScenarioState = null;
    const events: Array<{ occurrence: number; subject: unknown; kind: unknown }> = [];
    try {
      for (let occurrence = 0; occurrence < 4; occurrence++) {
        const start = T0 + occurrence * 300_000;
        const hosts =
          rule === 'new_collector'
            ? occurrence === 0
              ? ['left']
              : ['left', 'right']
            : occurrence === 0
              ? ['left', 'right']
              : ['left'];
        await dataset.ingest({
          spans: hosts.map((service) => ({
            service,
            name: 'sample',
            kind: 'server' as const,
            startMs: start + 1000,
            durationMs: 1,
            status: 'ok' as const,
          })),
        });
        const result = await runOccurrence({
          runtime: await occurrenceRuntime(host, definition),
          runId: `${rule}-${occurrence}`,
          state,
          window: {
            from: new Date(start).toISOString(),
            to: new Date(start + 300_000).toISOString(),
            interval_ms: 300_000,
          },
        });
        state = result.state;
        events.push(
          ...result.records
            .filter((record) => record.attributes['noemata.alert.transition'] !== undefined)
            .map((record) => ({
              occurrence,
              subject: record.attributes['subject.name'],
              kind: record.attributes['noemata.alert.transition'],
            })),
        );
      }
      expect(
        events.sort(
          (a, b) =>
            a.occurrence - b.occurrence || String(a.subject).localeCompare(String(b.subject)),
        ),
      ).toEqual(
        rule === 'new_collector'
          ? [{ occurrence: 1, subject: 'right/main', kind: 'fired' }]
          : [{ occurrence: 3, subject: 'right/main', kind: 'fired' }],
      );
    } finally {
      await dataset.dispose();
    }
  },
);
