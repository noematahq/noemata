import { expect, it } from 'vitest';
import { demoDeploySummary } from './deploy_summary.ts';

it('summarizes a new cluster profile, services, ports, and estimated Docker memory', () => {
  expect(
    demoDeploySummary({
      clusterName: 'noemata-demo-0a1b2c3d',
      profile: 'slim',
      ports: { shop: 18081, clickhouse: { http: 18124, native: 19001 } },
      projectDir: '/tmp/noemata-demo',
      remoteClickHouse: null,
    }),
  ).toMatchInlineSnapshot(`
    "In Docker, the k3d cluster noemata-demo-0a1b2c3d:
      • ClickHouse, which stores the telemetry
      • OpenTelemetry collectors for the cluster, its node, and the shop
      • The OpenTelemetry demo shop, slim profile: The standard profile without the Kafka pipeline and with two Locust users.
    On this machine:
      • The Noemata server and UI, from /tmp/noemata-demo
      • A collector that sends this machine's telemetry to the cluster's ClickHouse
    Ports: ClickHouse on localhost:18124 (HTTP) and localhost:19001 (native), the shop on localhost:18081.
    Estimated Docker memory for this profile: 7 GiB. The first start downloads several gigabytes of images."
  `);
});
