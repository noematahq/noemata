import { describe, expect, it } from 'vitest';
import yaml from 'yaml';
import { type K8sObject, readCollectorConfig, readObject } from './manifests.ts';

interface Container {
  name: string;
  env?: { name: string; value?: string }[];
}

type Deployment = K8sObject & { spec: { template: { spec: { containers: Container[] } } } };

const IDENTITY_VARIABLES = [
  'K8S_CLUSTER_NAME',
  'CLOUD_PROVIDER',
  'CLOUD_PLATFORM',
  'CLOUD_ACCOUNT_ID',
];

async function collectorEnv(relativePath: string): Promise<Record<string, string | undefined>> {
  const { spec } = await readObject<Deployment>(relativePath, 'Deployment', 'otel-collector');
  const container = spec.template.spec.containers.find((c) => c.name === 'otel-collector');
  return Object.fromEntries((container?.env ?? []).map((entry) => [entry.name, entry.value]));
}

describe('cluster identity', () => {
  it('reads every identity attribute from the environment', async () => {
    const config = await readCollectorConfig('base/collector.yaml', 'otel-collector-config');
    const transform = config.processors['transform/cluster_identity'] as {
      trace_statements: { statements: string[] }[];
    };
    const statements = transform.trace_statements.flatMap((block) => block.statements);
    for (const variable of IDENTITY_VARIABLES) {
      expect(statements.some((s) => s.includes(`\${env:${variable}}`))).toBe(true);
    }
    // Each cloud attribute is only set when its variable is non-empty.
    for (const variable of IDENTITY_VARIABLES.slice(1)) {
      expect(statements.some((s) => s.includes(`"\${env:${variable}}" != ""`))).toBe(true);
    }
  });

  it('declares every variable in the base and names the cluster in each overlay', async () => {
    const base = await collectorEnv('base/collector.yaml');
    expect(Object.keys(base)).toEqual(expect.arrayContaining(IDENTITY_VARIABLES));

    const gke = await collectorEnv('gke/platform/patches/cluster-identity.yaml');
    expect(gke).toEqual({
      K8S_CLUSTER_NAME: 'noemata-otel-demo',
      CLOUD_PROVIDER: 'gcp',
      CLOUD_PLATFORM: 'gcp_kubernetes_engine',
      CLOUD_ACCOUNT_ID: 'noemata',
    });

    const local = await collectorEnv('local/patches/cluster-identity.yaml');
    expect(local).toEqual({ K8S_CLUSTER_NAME: 'noemata-demo' });
  });

  it('sets OBI cluster_name to the GKE collector cluster name', async () => {
    const configMap = await readObject<K8sObject & { data: { 'obi-config.yml': string } }>(
      'gke/platform/obi.yaml',
      'ConfigMap',
      'obi-config',
    );
    const config = yaml.parse(configMap.data['obi-config.yml']) as {
      attributes: { kubernetes: { cluster_name: string } };
    };
    const gke = await collectorEnv('gke/platform/patches/cluster-identity.yaml');
    expect(config.attributes.kubernetes.cluster_name).toBe(gke.K8S_CLUSTER_NAME);
  });

  it('selects the endpoint identity the OBI streams read on every network metric', async () => {
    const configMap = await readObject<K8sObject & { data: { 'obi-config.yml': string } }>(
      'gke/platform/obi.yaml',
      'ConfigMap',
      'obi-config',
    );
    const config = yaml.parse(configMap.data['obi-config.yml']) as {
      metrics: { features: string[] };
      attributes: { select: Record<string, { include: string[] }> };
    };
    expect(config.metrics.features).toEqual(
      expect.arrayContaining(['network', 'network_flow_packets', 'stats_tcp_failed_connections']),
    );
    const endpointIdentity = [
      'k8s.cluster.name',
      'k8s.src.namespace',
      'k8s.src.owner.name',
      'k8s.src.owner.type',
      'k8s.dst.namespace',
      'k8s.dst.owner.name',
      'k8s.dst.owner.type',
      'src.zone',
      'dst.zone',
      'obi.ip',
    ];
    // OBI applies each `select` entry to its named metric. On k3d, the glob
    // `obi.network.flow.*` matched only the packet counter.
    for (const metric of ['obi.network.flow.bytes', 'obi.network.flow.packets']) {
      expect(config.attributes.select[metric]!.include).toEqual(
        expect.arrayContaining([
          ...endpointIdentity,
          'direction',
          'k8s.src.node.name',
          'k8s.dst.node.name',
        ]),
      );
    }
    expect(config.attributes.select['obi.stat.tcp.*']!.include).toEqual(
      expect.arrayContaining([...endpointIdentity, 'network.tcp.handshake.role']),
    );
    expect(config.attributes.select['obi.stat.tcp.failed.connections']!.include).toContain(
      'reason',
    );
  });
});
