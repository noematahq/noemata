import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { playOccurrences } from './detection_scenario.ts';

const detectors = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/codex/frames/detectors.workflows.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  workflows: { compaction_storm: { execute: { threshold: DetectionThreshold } } };
};
let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx?.dispose();
});

it('admits breached instances beyond the first twenty rows and retains active instances until recovery', async () => {
  const played = await playOccurrences({
    ctx,
    name: 'pack-admission',
    execute: {
      threshold: {
        ...detectors.workflows.compaction_storm.execute.threshold,
        from: 'traces',
        where: "ServiceName != ''",
        group_by: 'ServiceName',
        value: 'count()',
        attributes: {},
        resource_attributes: { 'service.name': { sql: 'ServiceName' } },
        order_by: { by: { ServiceName: 'ASC' } },
      },
    },
    script: [0, 1, 2, 3],
    spans: (phase, window) =>
      phase === 3
        ? []
        : Array.from({ length: 41 }, (_, index) => {
            const service = `${index < 20 ? 'a' : 'b'}${String(index).padStart(2, '0')}`;
            const count =
              index < 20 || phase === 2 ? 1 : phase === 1 && index === 40 ? 5 : index - 10;
            return Array.from({ length: count }, (_, at) => ({
              service,
              name: `op-${at}`,
              kind: 'server' as const,
              startMs: Date.parse(window.from) + 1000 + at,
              durationMs: 5,
              status: 'ok' as const,
            }));
          }).flat(),
  });
  const instances = Array.from({ length: 20 }, (_, index) => `b${index + 21}`);
  expect(
    played.records.map((records) =>
      records
        .map((record) => [
          record.attributes['noemata.alert.transition'],
          record.attributes['noemata.detection.group.ServiceName'],
        ])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    ),
  ).toEqual([
    instances.map((instance) => ['fired', instance]),
    [],
    instances.map((instance) => ['resolved', instance]),
    [],
  ]);
});
