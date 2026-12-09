import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  lifetime.abort();
  await client.close();
});

const cases = [
  ['idle', '0.05', '0.1', 3, 1],
  ['zero usage', '0', '0', 3, 1],
  ['missing CPU', 'NULL', '0.1', 3, 0],
  ['missing memory', '0.05', 'NULL', 3, 0],
  ['missing both', 'NULL', 'NULL', 3, 0],
  ['non-finite CPU', 'nan', '0.1', 3, 0],
  ['non-finite memory', '0.05', 'nan', 3, 0],
  ['busy CPU', '0.8', '0.1', 3, 0],
  ['busy memory', '0.05', '0.8', 3, 0],
  ['small fleet', '0.05', '0.1', 2, 0],
] as const;

it.for(['hosts', 'k8s'] as const)('%s requires both utilization readings', async (pack) => {
  const detectors = JSON.parse(
    readFileSync(
      new URL(
        `../../../../../packages/integrations/opentelemetry/frames/${pack}/detectors.workflows.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    workflows: Record<string, { execute: { threshold: { value: string; require: string } } }>;
  };
  const rule = pack === 'hosts' ? 'host_underutilized' : 'node_underutilized';
  const threshold = detectors.workflows[rule]!.execute.threshold;
  const results = await Promise.all(
    cases.map(async ([name, cpu, memory, fleet]) => {
      const response = await client.query({
        query: `SELECT toUInt8(ifNull((${threshold.require}) AND (${threshold.value}) < 1, 0)) AS Recommends
          FROM (SELECT Cpu, Memory, Cpu AS CpuShare, Memory AS MemoryShare,
            ${fleet} AS HostCount, ${fleet} AS NodeCount, if(${fleet} >= 3, 'gcp', '') AS CloudProvider
            FROM values('Cpu Nullable(Float64), Memory Nullable(Float64)', (${cpu}, ${memory})))`,
        format: 'JSONEachRow',
        abort_signal: lifetime.signal,
      });
      return [name, await response.json<{ Recommends: number }>()];
    }),
  );
  expect(Object.fromEntries(results)).toEqual(
    Object.fromEntries(cases.map(([name, , , , expected]) => [name, [{ Recommends: expected }]])),
  );
});
