import { deserialize, serialize } from 'node:v8';
import { expect, test } from 'vitest';
import { recordCatalog, replayCatalog, type RecordedCatalog } from './catalog.ts';

test('catalog recordings preserve rollup semantics without serialized query nodes', () => {
  const recorded: RecordedCatalog = new Map([
    [
      'otel_traces',
      [
        {
          table: 'rollup_target',
          name: 'requests',
          hash: 'abcdef01',
          grainMs: 60000,
          nullableColumns: new Set(['ServiceName']),
          measures: new Set(['Count']),
          from: null,
          ready: true,
          retired: false,
          covered: { fromMs: 0, toMs: 60000 },
          retentionMs: null,
          owner: { declaration: 'test#requests', frame_id: 'test' },
          dimensions: [{ name: 'service', sql: 'ServiceName' }],
          definition: {
            timestamp: 'Timestamp',
            dimensions: [{ name: 'service', sql: 'ServiceName' }],
            where: ["ServiceName != ''"],
            states: [{ name: 'count', sql: 'count()', merge: 'sum' }],
          },
        },
      ],
    ],
  ]);
  const restored = replayCatalog(deserialize(serialize(recorded)));
  expect(recordCatalog(restored)).toEqual(recorded);
  expect(restored.get('otel_traces')?.rollups[0]?.definition.where).toHaveLength(1);
});
