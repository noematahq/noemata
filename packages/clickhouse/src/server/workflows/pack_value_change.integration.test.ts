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

expectPlannerRefusals({
  'JOIN unmatched-value semantics are not known for this column type': 3,
  'SELECT contains an unsupported aggregate or an ungrouped column': 3,
});

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

const cases = [
  ['clickhouse/frames', 'schema_changed', 'columns'],
  ['clickhouse/frames', 'replica_count_changed', 'replicas'],
  ['clickhouse/frames', 'settings_changed', 'host_server_settings'],
  ['opentelemetry/frames/hosts', 'host_resized', 'hostmetrics'],
  ['opentelemetry/frames/hosts', 'os_version_changed', 'hostmetrics'],
  ['opentelemetry/frames/k8s', 'hpa_bounds_changed', 'k8s_hpa'],
] as const;

test.for(cases)(
  '%s %s retains exact before/after values through reversions',
  async ([pack, name, table]) => {
    const file = JSON.parse(
      readFileSync(
        new URL(
          `../../../../../packages/integrations/${pack}/detectors.workflows.json`,
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      workflows: Record<string, WorkflowDefinition>;
    };
    const definition = file.workflows[name]!;
    const execute = definition.execute;
    if (!('value_change' in execute)) {
      throw new Error(`Expected value_change: ${name}`);
    }
    const dataset = await ctx.createDataset();
    const document = documentFromDefinition(
      frameDocumentKind,
      {
        view: {
          tables: {
            [table]: {
              table: {
                from: dataset.tableName('traces'),
                timestamp: 'Timestamp',
                with: {
                  HostName: "'host'",
                  Host: "'host'",
                  OsVersion: 'SpanName',
                  Database: "'db'",
                  Table: "'table'",
                  IsSystemTable: 'false',
                  ColumnsHash: 'cityHash64(arraySort(groupArray(SpanName)))',
                  TotalReplicas: 'toUInt64(SpanName)',
                  SettingName: "'setting'",
                  SettingValue: 'SpanName',
                  IsChanged: "SpanName != '1'",
                  MetricName: "SpanAttributes['metric']",
                  Value: 'toFloat64(SpanName)',
                  TimeUnix: 'Timestamp',
                  Attributes: "map('state', SpanAttributes['state'])",
                  K8sClusterName: "'cluster'",
                  K8sNamespaceName: "'ns'",
                  K8sHpaName: "'hpa'",
                  K8sHpaUid: "'hpa-uid'",
                  CoresLogical:
                    "argMaxIf(Value, TimeUnix, MetricName = 'system.cpu.logical.count')",
                  MemBytes: "sumIf(Value, MetricName = 'system.memory.usage')",
                  HpaMinReplicas: "argMaxIf(Value, TimeUnix, MetricName = 'k8s.hpa.min_replicas')",
                  HpaMaxReplicas: "argMaxIf(Value, TimeUnix, MetricName = 'k8s.hpa.max_replicas')",
                },
              },
            },
          },
        },
      },
      { path: `@frames/${name}/index.frame.json` },
    );
    const view = await new FrameViews(async (ref) => {
      throw new Error(`Unexpected import ${ref}`);
    }, clickhouseViewDialect).view(document);
    using host = new ScenarioHost(
      ctx.engine,
      workflowHostOf({
        frameDocumentId: name,
        view,
        settings: { default_timerange: { from: 'now-1d' } },
      }),
    );
    let state: ScenarioState = null;
    const changes: unknown[][][] = [];
    try {
      for (const [index, value] of [1, 2, 1].entries()) {
        const span = (metric: string, reading: number, stateName = ''): SyntheticSpan => ({
          service: '',
          name: String(reading),
          kind: 'server',
          status: 'ok',
          startMs: T0 + index * 60_000 + 1000,
          durationMs: 1,
          attributes: { metric, state: stateName },
        });
        const spans =
          name === 'host_resized'
            ? [
                span('system.cpu.logical.count', value),
                span('system.memory.usage', value * 1024, 'used'),
                span('system.memory.usage', value * 1024, 'free'),
              ]
            : name === 'hpa_bounds_changed'
              ? [span('k8s.hpa.min_replicas', value), span('k8s.hpa.max_replicas', value * 4)]
              : [span('system.cpu.time', value)];
        await dataset.ingest({ spans });
        const result = await runOccurrence({
          runtime: await occurrenceRuntime(host, scenarioDefinition(name, execute)),
          runId: `${name}-${index}`,
          window: occurrenceWindow(index + 1),
          state,
        });
        state = result.state;
        changes.push(
          result.records
            .filter((record) => record.attributes['noemata.detection.kind'] !== undefined)
            .map((record) => [
              record.attributes['noemata.value_change.from'],
              record.attributes['noemata.value_change.to'],
            ]),
        );
      }
      expect(changes.map((rows) => rows.length)).toEqual([0, 1, 1]);
      expect(changes[2]).toEqual([[changes[1]![0]![1], changes[1]![0]![0]]]);
      expect(changes[1]![0]![0]).not.toEqual(changes[1]![0]![1]);
    } finally {
      await dataset.dispose();
    }
  },
);
