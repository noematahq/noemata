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

/** An authored `select`: bare column names and `{ as: { Name: sql } }` items. */
type AuthoredSelect = Array<string | { as: Record<string, string> }>;

interface AuthoredScan {
  from: string;
  select: AuthoredSelect;
  where: string;
  group_by: string;
}

/** Renders an authored `select` as a SQL select list. */
function selectSQL(select: AuthoredSelect): string {
  return select
    .flatMap((item) =>
      typeof item === 'string'
        ? [item]
        : Object.entries(item.as).map(([name, sql]) => `${sql} AS ${name}`),
    )
    .join(', ');
}

const detectors = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/opentelemetry/frames/detectors.workflows.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  workflows: {
    traffic_drop: {
      execute: {
        threshold: {
          from: {
            '@expr/query': {
              from: { '@expr/query': AuthoredScan };
              as: string;
              left_join: {
                from: { '@expr/query': AuthoredScan };
                as: string;
                on: string;
              };
              select: AuthoredSelect;
            };
          };
        };
      };
    };
    version_canary: { execute: { threshold: { from: { '@expr/query': { sql: string } } } } };
  };
};

const occurrenceEnds = ['2020-01-08T00:00:00Z', '2021-01-08T00:00:00Z'];

it.for(occurrenceEnds)(
  'close_wait_growth compares historical gauge windows ending %s',
  async (end) => {
    const hosts = JSON.parse(
      readFileSync(
        new URL(
          '../../../../../packages/integrations/opentelemetry/frames/hosts/detectors.workflows.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      workflows: {
        close_wait_growth: {
          execute: {
            threshold: {
              from: {
                '@expr/query': {
                  select: AuthoredSelect;
                  where: string;
                  group_by: string;
                };
              };
            };
          };
        };
      };
    };
    const authored = hosts.workflows.close_wait_growth.execute.threshold.from['@expr/query'];
    const select = selectSQL(authored.select);
    const response = await client.query({
      query: `WITH ${Date.parse(end)} AS _time_end, hostmetrics AS (
      SELECT 'host-a' AS HostName, 'system.network.connections' AS MetricName,
        'CLOSE_WAIT' AS ConnectionState, toFloat64(if(number = 0, 80, 10)) AS Value,
        fromUnixTimestamp64Milli(_time_end) - toIntervalSecond(if(number = 0, 60, 7200)) AS TimeUnix
      FROM numbers(3)
    ) SELECT ${select} FROM hostmetrics WHERE ${authored.where} GROUP BY ${authored.group_by}`,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await response.json()).toEqual([{ HostName: 'host-a', Current: 80, Baseline: 10 }]);
  },
);

it.for(occurrenceEnds)(
  'traffic_drop compares the requested historical windows ending %s',
  async (end) => {
    const authored = detectors.workflows.traffic_drop.execute.threshold.from['@expr/query'];
    const services = authored.from['@expr/query'];
    const counts = authored.left_join.from['@expr/query'];
    const response = await client.query({
      query: `WITH ${Date.parse(end)} AS _time_end, traces AS (
      SELECT 'checkout' AS ServiceName, true AS IsEntrySpan,
        fromUnixTimestamp64Milli(_time_end) - toIntervalSecond(if(number < 5, 60, if(number < 55, 86460, 604860))) AS Timestamp
      FROM numbers(105)
      UNION ALL
      SELECT 'inactive', true, fromUnixTimestamp64Milli(_time_end) - INTERVAL 2 DAY
      UNION ALL
      SELECT 'internal-only', false, fromUnixTimestamp64Milli(_time_end) - INTERVAL 1 MINUTE
      UNION ALL
      SELECT 'checkout', true, fromUnixTimestamp64Milli(_time_end) - INTERVAL 2 DAY
      UNION ALL
      SELECT '', true, fromUnixTimestamp64Milli(_time_end) - INTERVAL 1 MINUTE
    ) SELECT ${selectSQL(authored.select)}
      FROM (
        SELECT ${selectSQL(services.select)} FROM ${services.from}
        WHERE ${services.where} GROUP BY ${services.group_by}
      ) AS ${authored.as}
      LEFT JOIN (
        SELECT ${selectSQL(counts.select)} FROM ${counts.from}
        WHERE ${counts.where} GROUP BY ${counts.group_by}
      ) AS ${authored.left_join.as} ON ${authored.left_join.on}
      ORDER BY ServiceName`,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await response.json()).toEqual([
      { ServiceName: 'checkout', Current: 5, DayAgo: 50, WeekAgo: 50, Baseline: 50 },
      { ServiceName: 'inactive', Current: 0, DayAgo: 0, WeekAgo: 0, Baseline: 0 },
      { ServiceName: 'internal-only', Current: 0, DayAgo: 0, WeekAgo: 0, Baseline: 0 },
    ]);
  },
);

it.for(occurrenceEnds)(
  'version_canary evaluates deployment age at historical occurrence %s',
  async (end) => {
    const authored = detectors.workflows.version_canary.execute.threshold.from['@expr/query'].sql;
    const response = await client.query({
      query: `WITH ${Date.parse(end)} AS _time_end, traces AS (
      SELECT 'checkout' AS ServiceName, if(number < 300, 'v1', 'v2') AS ServiceVersion,
        fromUnixTimestamp64Milli(_time_end) - toIntervalSecond(if(number < 300, 7200, 3600)) AS Timestamp,
        true AS IsEntrySpan, number >= 300 AS IsError,
        toFloat64(if(number < 300, 10, 100) + number % 10) AS DurationMs
      FROM numbers(600)
    ) SELECT ServiceName, Version, NBefore, NAfter, Eligible, Regressed FROM (${authored})`,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await response.json()).toEqual([
      {
        ServiceName: 'checkout',
        Version: 'v2',
        NBefore: 300,
        NAfter: 300,
        Eligible: 1,
        Regressed: 1,
      },
    ]);
  },
);
