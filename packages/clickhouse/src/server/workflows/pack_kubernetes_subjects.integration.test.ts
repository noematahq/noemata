import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  tracesHost,
  T0,
} from './detection_scenario.ts';

const detectors = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/opentelemetry/frames/k8s/detectors.workflows.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  workflows: Record<
    string,
    {
      execute: Record<
        string,
        {
          attributes: NonNullable<DetectionThreshold['attributes']>;
        }
      >;
    }
  >;
};

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

it.for([
  ['workload_scaled', 'workload', 'K8sNamespaceName', 'K8sWorkloadName'],
  ['new_workload', 'workload', 'K8sNamespaceName', 'K8sWorkloadName'],
  ['idle_workload', 'workload', 'K8sNamespaceName', 'K8sWorkloadName'],
] as const)(
  '%s projects the grouped object identity into emitted records',
  async ([name, type, namespaceColumn, nameColumn]) => {
    const dataset = await ctx.createDataset();
    try {
      await dataset.ingest({
        spans: [
          { service: 'ns-a', name: 'worker' },
          { service: 'ns-a', name: 'other' },
          { service: 'ns-b', name: 'worker' },
        ].map((span) => ({
          ...span,
          kind: 'server' as const,
          startMs: T0 + 1000,
          durationMs: 1,
          status: 'ok' as const,
        })),
      });
      using host = await tracesHost(ctx, dataset, name);
      const attributes = Object.values(detectors.workflows[name]!.execute)[0]!.attributes;
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(
          host,
          scenarioDefinition(name, {
            steps: [
              {
                '@expr/query': {
                  sql: `SELECT 'cluster-a' AS K8sClusterName, ServiceName AS ${namespaceColumn}, SpanName AS ${nameColumn} FROM traces`,
                },
              },
              {
                '@expr/emit': {
                  log: {
                    event_name: 'noemata.extract',
                    body: { literal: 'Subject projection' },
                    attributes,
                  },
                },
              },
            ],
          }),
        ),
        runId: `${name}-subjects`,
        state: null,
        window: {
          from: new Date(T0).toISOString(),
          to: new Date(T0 + 60_000).toISOString(),
          interval_ms: 60_000,
        },
      });
      expect(
        result.records
          .map((record) => ({
            type: record.attributes['subject.type'],
            cluster: record.attributes['subject.k8s.cluster.name'],
            namespace: record.attributes['subject.k8s.namespace.name'],
            name: record.attributes['subject.name'],
          }))
          .sort((a, b) => `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`)),
      ).toEqual([
        { type, cluster: 'cluster-a', namespace: 'ns-a', name: 'other' },
        { type, cluster: 'cluster-a', namespace: 'ns-a', name: 'worker' },
        { type, cluster: 'cluster-a', namespace: 'ns-b', name: 'worker' },
      ]);
    } finally {
      await dataset.dispose();
    }
  },
);
