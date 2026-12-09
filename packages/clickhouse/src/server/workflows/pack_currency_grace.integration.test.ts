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
import type { ScenarioState } from './detection_scenario.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

const packs = [
  ['claude_code', 'claude_code_outdated', 'events'],
  ['codex', 'codex_outdated', 'native_events'],
  ['opentelemetry', 'sdk_outdated', 'logs'],
  ['otel_collector', 'collector_outdated', 'metrics_gauge'],
] as const;

it.for(packs)(
  '%s retains the currency grace across changing installed and fleet versions',
  async ([pack, rule, source]) => {
    const detectors = JSON.parse(
      readFileSync(
        new URL(
          `../../../../../packages/integrations/${pack}/frames/detectors.workflows.json`,
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      workflows: Record<string, { execute: { threshold: DetectionThreshold } }>;
    };
    const threshold = detectors.workflows[rule]!.execute.threshold;
    const query = threshold.from as { '@expr/query': { sql: string } };
    const dataset = await ctx.createDataset();
    using host = await tracesHost(ctx, dataset, rule);
    const sourceSQL = `SELECT ServiceName AS InstallationId, '' AS UserEmail, map('host.name', ServiceName) AS ResourceAttributes,
    SpanName AS AppVersion, Timestamp, ServiceName, 'test' AS TelemetrySdkLanguage,
    SpanName AS TelemetrySdkVersion, ServiceName AS HostName, ServiceName AS CollectorInstance,
    SpanName AS CollectorVersion, 'otelcol_process_memory_rss' AS MetricName,
    Timestamp AS TimeUnix FROM traces`;
    const execute = {
      threshold: {
        ...threshold,
        from: {
          '@expr/query': {
            ...query['@expr/query'],
            sql: `WITH ${source} AS (${sourceSQL}) ${query['@expr/query'].sql}`,
          },
        },
      },
    };
    const definition = scenarioDefinition(rule, execute);
    let state: ScenarioState = null;
    const transitions: Array<
      Array<{ kind: unknown; instance: unknown; action: unknown; body: unknown; day: number }>
    > = [];
    try {
      for (let day = 0; day < 10; day++) {
        const from = T0 + day * 86_400_000;
        await dataset.ingest({
          spans: ['candidate', 'newest'].map((service) => ({
            service,
            name: service === 'candidate' && day < 8 ? `1.0.${day}` : `2.0.${day}`,
            kind: 'server' as const,
            startMs: from + 1_000,
            durationMs: 5,
            status: 'ok' as const,
          })),
        });
        const result = await runOccurrence({
          runtime: await occurrenceRuntime(host, definition),
          runId: `${rule}-${day}`,
          window: {
            from: new Date(from).toISOString(),
            to: new Date(from + 86_400_000).toISOString(),
            interval_ms: 86_400_000,
          },
          state,
        });
        state = result.state;
        transitions.push(
          result.records.map((record) => ({
            kind: record.attributes['noemata.alert.transition'],
            instance: record.attributes['noemata.detection.instance'],
            action: record.attributes['noemata.recommendation.body'],
            body: record.body,
            day,
          })),
        );
      }
      const events = transitions.flat();
      expect(events.map((event) => event.kind)).toEqual(['fired', 'resolved']);
      expect(events[0]!.instance).toEqual(events[1]!.instance);
      if (rule === 'sdk_outdated' || rule === 'collector_outdated') {
        expect(events.map(({ action, day }) => ({ action, day }))).toEqual(
          events.map(({ day }) => {
            const installed = day < 8 ? `1.0.${day}` : `2.0.${day}`;
            const action =
              rule === 'sdk_outdated'
                ? `Update the test OpenTelemetry SDK for candidate from ${installed}: the fleet runs 2.0.${day}.`
                : `Update collector candidate from ${installed} to 2.0.${day}.`;
            return { action, day };
          }),
        );
      }
      expect(transitions.slice(0, 6).flat()).toEqual([]);
      expect(
        transitions
          .slice(6, 8)
          .flat()
          .map((event) => event.kind),
      ).toEqual(['fired']);
      expect(transitions[8]!.map((event) => event.kind)).toEqual(['resolved']);
      expect(transitions[9]).toEqual([]);
    } finally {
      await dataset.dispose();
    }
  },
);
