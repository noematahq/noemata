import { expect, it } from 'vitest';
import { parseEngineFull } from './engine_full.ts';

function parsed(engineFull: string): unknown {
  const { arguments: args, ttl, settings } = parseEngineFull(engineFull);
  return { arguments: args, ttl, settings: Object.fromEntries(settings) };
}

it('reads the engine arguments, the TTL clause, and the settings', () => {
  expect({
    exporter: parsed(
      'MergeTree PARTITION BY toDate(Timestamp) ORDER BY (toStartOfFiveMinutes(Timestamp), ServiceName, Timestamp) TTL toDateTime(Timestamp) + toIntervalDay(7) SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1',
    ),
    bare: parsed('MergeTree ORDER BY t SETTINGS index_granularity = 8192'),
    replacing: parsed(
      'ReplacingMergeTree(v, `is deleted`) ORDER BY tuple() TTL d + toIntervalMonth(1) SETTINGS index_granularity = 8192',
    ),
    replicated: parsed(
      "ReplicatedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', v) ORDER BY t SETTINGS index_granularity = 8192",
    ),
    replicatedPlain: parsed(
      "ReplicatedMergeTree('/clickhouse/tables/exp/rmt', '{replica}') ORDER BY t SETTINGS index_granularity = 8192",
    ),
    strings: parsed(
      "MergeTree ORDER BY t SETTINGS ttl_only_drop_parts = 0, storage_policy = 'default', min_bytes_for_wide_part = '10M', index_granularity = 8192",
    ),
    conditional: parsed(
      "MergeTree PARTITION BY (toDate(Timestamp), ServiceName = 'TTL') ORDER BY Timestamp TTL toDateTime(Timestamp) + toIntervalDay(if(ServiceName = 'SETTINGS x', 30, 7)) SETTINGS ttl_only_drop_parts = 1",
    ),
    noSettings: parsed('Memory'),
  }).toEqual({
    exporter: {
      arguments: [],
      ttl: 'toDateTime(Timestamp) + toIntervalDay(7)',
      settings: { index_granularity: '8192', ttl_only_drop_parts: '1' },
    },
    bare: { arguments: [], ttl: null, settings: { index_granularity: '8192' } },
    replacing: {
      arguments: ['v', 'is deleted'],
      ttl: 'd + toIntervalMonth(1)',
      settings: { index_granularity: '8192' },
    },
    replicated: { arguments: ['v'], ttl: null, settings: { index_granularity: '8192' } },
    replicatedPlain: { arguments: [], ttl: null, settings: { index_granularity: '8192' } },
    strings: {
      arguments: [],
      ttl: null,
      settings: {
        ttl_only_drop_parts: '0',
        storage_policy: 'default',
        min_bytes_for_wide_part: '10M',
        index_granularity: '8192',
      },
    },
    conditional: {
      arguments: [],
      ttl: "toDateTime(Timestamp) + toIntervalDay(if(ServiceName = 'SETTINGS x', 30, 7))",
      settings: { ttl_only_drop_parts: '1' },
    },
    noSettings: { arguments: [], ttl: null, settings: {} },
  });
});
