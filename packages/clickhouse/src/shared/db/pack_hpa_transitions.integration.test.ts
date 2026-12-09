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

it('counts observed HPA transitions without inventing a zero baseline', async () => {
  const detectors = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/opentelemetry/frames/k8s/detectors.workflows.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    workflows: {
      hpa_thrashing: { execute: { threshold: { from: { '@expr/query': { sql: string } } } } };
    };
  };
  const sql = detectors.workflows.hpa_thrashing.execute.threshold.from['@expr/query'].sql;
  const response = await client.query({
    query: `WITH metrics_gauge AS (
      SELECT Offset AS TimeUnix, Value, 'cluster' AS K8sClusterName, 'ns' AS K8sNamespaceName,
        map('k8s.hpa.name', HpaName) AS ResourceAttributes, concat(HpaName, '-uid') AS K8sHpaUid,
        '' AS ServiceName,
        'k8s.hpa.current_replicas' AS MetricName
      FROM values('HpaName String, Offset UInt64, Value Float64',
        ('single', 0, 3), ('steady', 0, 3), ('steady', 1, 3),
        ('from-zero', 0, 0), ('from-zero', 1, 1))
      UNION ALL
      SELECT number, toFloat64(1 + number % 2), 'cluster', 'ns',
        map('k8s.hpa.name', 'six'), 'six-uid', '', 'k8s.hpa.current_replicas' FROM numbers(7)
      UNION ALL
      SELECT number, toFloat64(1 + number % 2), 'cluster', 'ns',
        map('k8s.hpa.name', 'seven'), 'seven-uid', '', 'k8s.hpa.current_replicas' FROM numbers(8)
    ) ${sql} ORDER BY K8sHpaName`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual([
    {
      K8sClusterName: 'cluster',
      K8sNamespaceName: 'ns',
      K8sHpaName: 'from-zero',
      K8sHpaUid: 'from-zero-uid',
      Changes: 1,
    },
    {
      K8sClusterName: 'cluster',
      K8sNamespaceName: 'ns',
      K8sHpaName: 'seven',
      K8sHpaUid: 'seven-uid',
      Changes: 7,
    },
    {
      K8sClusterName: 'cluster',
      K8sNamespaceName: 'ns',
      K8sHpaName: 'single',
      K8sHpaUid: 'single-uid',
      Changes: 0,
    },
    {
      K8sClusterName: 'cluster',
      K8sNamespaceName: 'ns',
      K8sHpaName: 'six',
      K8sHpaUid: 'six-uid',
      Changes: 6,
    },
    {
      K8sClusterName: 'cluster',
      K8sNamespaceName: 'ns',
      K8sHpaName: 'steady',
      K8sHpaUid: 'steady-uid',
      Changes: 0,
    },
  ]);
});
