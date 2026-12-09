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

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

it('counts uptime resets and process replacements per collector, but not concurrent replicas', async () => {
  const templates = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/otel_collector/frames/workflows.templates.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    templates: {
      workflows: {
        collector_restart_churn: {
          partial: {
            parameters: { properties: { threshold: { default: number } } };
            template: { execute: { threshold: DetectionThreshold } };
          };
        };
      };
    };
  };
  const authored = templates.templates.workflows.collector_restart_churn.partial;
  const threshold = authored.template.execute.threshold;
  const query = threshold.from as { '@expr/query': { sql: string } };
  const dataset = await ctx.createDataset();
  using host = await tracesHost(ctx, dataset, 'collector_restarts');
  const series = [
    {
      host: 'reset',
      values: [1000, 10, 500, 5],
      minutes: [0, 10, 20, 30],
      processes: ['same', 'same', 'same', 'same'],
    },
    {
      host: 'boundary',
      values: [1000, 20, 700, 5],
      minutes: [-1, 0, 10, 20],
      processes: ['a', 'b', 'b', 'c'],
    },
    {
      host: 'one-reset',
      values: [1000, 10, 500],
      minutes: [0, 10, 20],
      processes: ['a', 'b', 'b'],
    },
    { host: 'ids-only', values: [100, 200, 300], minutes: [0, 10, 20], processes: ['a', 'b', 'c'] },
    {
      host: 'old-reset',
      values: [1000, 10, 2000],
      minutes: [-45, -40, 0],
      processes: ['a', 'b', 'b'],
    },
    {
      host: 'other-host',
      values: [5000, 5600, 6200],
      minutes: [0, 10, 20],
      processes: ['same', 'same', 'same'],
    },
    {
      host: 'replicas',
      values: [1000, 100, 1060, 160, 1120, 220],
      minutes: [0, 0, 1, 1, 2, 2],
      processes: ['a', 'b', 'a', 'b', 'a', 'b'],
    },
    {
      host: 'replaced',
      values: [1000, 500, 5, 1100, 3, 1700],
      minutes: [0, 0, 10, 10, 20, 20],
      processes: ['a', 'b', 'a2', 'b', 'a3', 'b'],
    },
  ];
  await dataset.ingest({
    spans: series.flatMap((series) =>
      series.values.map((value, index) => ({
        service: series.host,
        name: series.processes[index]!,
        kind: 'server' as const,
        startMs: T0 + series.minutes[index]! * 60_000,
        durationMs: value,
        status: 'ok' as const,
      })),
    ),
  });
  const sourceSQL =
    "SELECT *, 'otelcol-contrib' AS ServiceName FROM (SELECT ServiceName AS HostName, 'main' AS CollectorInstance, SpanName AS ServiceInstanceId, Timestamp AS TimeUnix, toFloat64(Duration) / 1000000 AS Value, 'otelcol_process_uptime' AS MetricName FROM traces)";
  try {
    const result = await runOccurrence({
      runtime: await occurrenceRuntime(
        host,
        scenarioDefinition('collector_restarts', {
          threshold: {
            ...threshold,
            from: {
              '@expr/query': {
                ...query['@expr/query'],
                sql: `WITH metrics_sum AS (${sourceSQL}) ${query['@expr/query'].sql}`,
              },
            },
            alert: {
              levels: { warning: { above: authored.parameters.properties.threshold.default } },
            },
          },
        }),
      ),
      runId: 'first',
      window: {
        from: new Date(T0).toISOString(),
        to: new Date(T0 + 3_600_000).toISOString(),
        interval_ms: 3_600_000,
      },
      state: null,
    });
    expect(
      result.records
        .map((record) => ({
          subject: record.attributes['subject.name'],
          kind: record.attributes['noemata.alert.transition'],
        }))
        .sort((a, b) => String(a.subject).localeCompare(String(b.subject))),
    ).toEqual([
      { subject: 'boundary/main', kind: 'fired' },
      { subject: 'replaced/main', kind: 'fired' },
      { subject: 'reset/main', kind: 'fired' },
    ]);
  } finally {
    await dataset.dispose();
  }
});
