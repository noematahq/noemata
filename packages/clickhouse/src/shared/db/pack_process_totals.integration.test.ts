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

const MEASURES = [
  ['ProcRssBytes', 'process.memory.usage'],
  ['ProcThreads', 'process.threads'],
  ['ProcOpenFds', 'process.open_file_descriptors'],
] as const;

/** The types of `TimeUnix` in the metric tables of current and older collectors. */
const TIME_TYPES = ['DateTime', 'DateTime64(9)'] as const;

/**
 * Two scrapes of two processes of one executable. The collector stamps each
 * process of a scrape separately, so the two samples differ by 200 ms.
 */
const SAMPLES = [
  ['2026-01-01 00:00:10.100000000', 100],
  ['2026-01-01 00:00:10.300000000', 200],
  ['2026-01-01 00:00:20.100000000', 50],
  ['2026-01-01 00:00:20.300000000', 60],
] as const;

it.for(TIME_TYPES.flatMap((type) => MEASURES.map((measure) => [type, ...measure] as const)))(
  'with TimeUnix %s, %s is the largest total across the processes of one scrape',
  async ([type, name, metric]) => {
    const definition = JSON.parse(
      readFileSync(
        new URL(
          '../../../../../packages/integrations/opentelemetry/frames/views/hosts.frame.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      view: {
        tables: {
          host_processes: {
            timeseries: { with: Record<string, { value: { expression: string } }> };
          };
        };
      };
    };
    const expression =
      definition.view.tables.host_processes.timeseries.with[name]!.value.expression;
    const rows = SAMPLES.map(([at, value]) => `('${at}', '${metric}', ${value})`).join(', ');
    const response = await client.query({
      query: `SELECT ${expression} AS Peak FROM (
        SELECT CAST(At AS ${type}) AS TimeUnix, MetricName, Value
        FROM values('At DateTime64(9), MetricName String, Value Float64', ${rows})
      )`,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await response.json()).toEqual([{ Peak: 300 }]);
  },
);
