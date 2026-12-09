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

const packs = [
  ['claude_code', 'claude_code_outdated', 'events', 'InstallationId'],
  ['codex', 'codex_outdated', 'native_events', 'Host'],
  ['opentelemetry', 'sdk_outdated', 'logs', 'ServiceName'],
  ['otel_collector', 'collector_outdated', 'metrics_gauge', 'CollectorInstance'],
] as const;

const cases = [
  ['numeric release', '2.9.9', '2.10.0', 1],
  ['prerelease below release', '2.10.0-beta.1', '2.10.0', 1],
  ['release above prerelease', '2.10.0', '2.10.0-beta.1', 0],
  ['zero patch prerelease', '0.107.0-alpha.1', '0.107.0', 1],
  ['numeric prerelease', '2.10.0-beta.2', '2.10.0-beta.10', 1],
  ['numeric below text', '2.10.0-1', '2.10.0-alpha', 1],
  ['prerelease prefix', '2.10.0-beta', '2.10.0-beta.1', 1],
  ['build metadata ignored', '2.10.0', '2.10.0+build.7', 0],
  ['prerelease build ignored', '2.10.0-beta.1', '2.10.0-beta.1+build.7', 0],
] as const;

it('compares collector versions across hosts sharing the same workspace label', async () => {
  const detectors = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/otel_collector/frames/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    workflows: {
      collector_outdated: {
        execute: { threshold: { from: { '@expr/query': { sql: string } } } };
      };
    };
  };
  const sql = detectors.workflows.collector_outdated.execute.threshold.from['@expr/query'].sql;
  const response = await client.query({
    query: `WITH metrics_gauge AS (SELECT *, 'main' AS CollectorInstance, 'otelcol-contrib' AS ServiceName, 'otelcol_process_memory_rss' AS MetricName, now() AS TimeUnix FROM values('HostName String, CollectorVersion String', ('left', '1.0.0'), ('right', '2.0.0'))) SELECT HostName, CollectorInstance, toUInt8(Behind) AS Behind FROM (${sql}) ORDER BY HostName`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual([
    { HostName: 'left', CollectorInstance: 'main', Behind: 1 },
    { HostName: 'right', CollectorInstance: 'main', Behind: 0 },
  ]);
});

it.for(packs)(
  '%s compares fleet versions with release and prerelease precedence',
  async ([pack, rule, source, identity]) => {
    const detectors = JSON.parse(
      readFileSync(
        new URL(
          `../../../../../packages/integrations/${pack}/frames/detectors.workflows.json`,
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      workflows: Record<
        string,
        { execute: { threshold: { from: { '@expr/query': { sql: string } } } } }
      >;
    };
    const authored = detectors.workflows[rule]!.execute.threshold.from['@expr/query'].sql;
    const results = await Promise.all(
      cases.map(async ([name, candidate, newest]) => {
        const rows = `SELECT instance AS InstallationId, '' AS UserEmail, map('host.name', instance) AS ResourceAttributes,
      version AS AppVersion, now() AS Timestamp, instance AS ServiceName,
      'test' AS TelemetrySdkLanguage, version AS TelemetrySdkVersion,
      instance AS HostName, instance AS CollectorInstance, version AS CollectorVersion,
      'otelcol_process_memory_rss' AS MetricName, now() AS TimeUnix
      FROM values('instance String, version String', ('candidate', '${candidate}'), ('newest', '${newest}'))`;
        const response = await client.query({
          query: `WITH ${source} AS (${rows}) SELECT toUInt8(Behind) AS Behind FROM (${authored}) WHERE ${identity} = 'candidate'`,
          format: 'JSONEachRow',
          abort_signal: lifetime.signal,
        });
        return [name, await response.json<{ Behind: number }>()];
      }),
    );
    expect(Object.fromEntries(results)).toEqual(
      Object.fromEntries(cases.map(([name, , , behind]) => [name, [{ Behind: behind }]])),
    );
  },
);
