import { parse, stringify } from 'yaml';
import { type K8sObject, parseManifest } from '@noemata/demo/manifests.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';

/** The Secret that supplies the remote ClickHouse account to the collectors. */
export const CLICKHOUSE_CREDENTIALS_SECRET = 'clickhouse-credentials';

/** The objects in `k8s/base/clickhouse.yaml` removed for a remote ClickHouse. */
const IN_CLUSTER_CLICKHOUSE_OBJECTS = new Set([
  'ConfigMap/clickhouse-config',
  'StatefulSet/clickhouse',
  'Service/clickhouse',
  'Service/clickhouse-metrics',
]);

/** The platform collector objects that reference in-cluster ClickHouse. */
const PLATFORM_COLLECTOR = {
  configMap: 'otel-collector-config',
  configKey: 'config.yaml',
  workload: 'Deployment/otel-collector',
  waitContainer: 'wait-for-clickhouse',
  prometheusReceiver: 'prometheus/clickhouse',
  prometheusProcessor: 'resource/clickhouse',
  prometheusPipeline: 'metrics/clickhouse',
  prometheusTargetEnv: 'CLICKHOUSE_PROMETHEUS_TARGET',
} as const;

/** The shop chart's collector, which writes to ClickHouse directly. */
const SHOP_COLLECTOR = {
  configMap: 'otel-collector-agent',
  configKey: 'relay',
  workload: 'DaemonSet/otel-collector-agent',
} as const;

/** The ClickHouse a remote demo's collectors write to. */
export interface RemoteClickHouseTarget {
  /** Host name of the ClickHouse server. */
  readonly host: string;
  /** Native protocol port, such as 9440 for TLS. */
  readonly nativePort: number;
  /** Whether the native connection uses TLS. */
  readonly secure: boolean;
  /** The demo's database, which receives the telemetry tables. */
  readonly database: string;
  readonly auth: BasicAuth;
}

type Container = {
  name: string;
  env?: { name: string; value?: string }[];
  envFrom?: { secretRef: { name: string } }[];
};
type Workload = K8sObject & {
  spec: { template: { spec: { containers: Container[]; initContainers?: Container[] } } };
};
type ConfigMap = K8sObject & { data: Record<string, string> };
type CollectorConfig = {
  receivers?: Record<string, unknown>;
  processors?: Record<string, unknown>;
  exporters: { clickhouse: Record<string, unknown> };
  service: { pipelines: Record<string, unknown> };
};

/**
 * Rewrites the platform manifest for a remote ClickHouse:
 *
 * - Removes the in-cluster ClickHouse objects.
 * - Points the platform collector's `clickhouse` exporter at `target`, with
 *   the account from the {@link CLICKHOUSE_CREDENTIALS_SECRET} Secret, which
 *   the manifest gains.
 * - Removes the collector's scrape of the in-cluster ClickHouse's Prometheus
 *   endpoint and its init container, which waits for the in-cluster
 *   ClickHouse and its telemetry tables. Apply the result after the tables
 *   exist in `target`, because the collector then starts without waiting.
 */
export function remotePlatformManifest(manifest: string, target: RemoteClickHouseTarget): string {
  const objects = parseManifest(manifest).filter(
    (object) => !IN_CLUSTER_CLICKHOUSE_OBJECTS.has(objectKey(object)),
  );
  const config = findObject<ConfigMap>(objects, `ConfigMap/${PLATFORM_COLLECTOR.configMap}`);
  config.data[PLATFORM_COLLECTOR.configKey] = rewriteCollectorConfig(
    config.data[PLATFORM_COLLECTOR.configKey]!,
    target,
    (collector) => {
      delete collector.receivers?.[PLATFORM_COLLECTOR.prometheusReceiver];
      delete collector.processors?.[PLATFORM_COLLECTOR.prometheusProcessor];
      delete collector.service.pipelines[PLATFORM_COLLECTOR.prometheusPipeline];
    },
  );
  const workload = findObject<Workload>(objects, PLATFORM_COLLECTOR.workload);
  const pod = workload.spec.template.spec;
  pod.initContainers = pod.initContainers?.filter(
    (container) => container.name !== PLATFORM_COLLECTOR.waitContainer,
  );
  if (pod.initContainers?.length === 0) {
    delete pod.initContainers;
  }
  for (const container of pod.containers) {
    container.env = container.env?.filter(
      (entry) => entry.name !== PLATFORM_COLLECTOR.prometheusTargetEnv,
    );
  }
  addCredentials(workload);
  // `kubectl apply` receives this manifest without a namespace, so the Secret
  // takes the namespace kustomize set on the collector.
  const namespace = (workload.metadata as { namespace?: string }).namespace;
  return toManifest([credentialsSecret(target.auth, namespace), ...objects]);
}

/**
 * Points the shop collector's `clickhouse` exporter at `target` and adds the
 * {@link CLICKHOUSE_CREDENTIALS_SECRET} account reference to its manifest.
 */
export function remoteShopManifest(manifest: string, target: RemoteClickHouseTarget): string {
  const objects = parseManifest(manifest);
  const config = findObject<ConfigMap>(objects, `ConfigMap/${SHOP_COLLECTOR.configMap}`);
  config.data[SHOP_COLLECTOR.configKey] = rewriteCollectorConfig(
    config.data[SHOP_COLLECTOR.configKey]!,
    target,
    () => {},
  );
  addCredentials(findObject<Workload>(objects, SHOP_COLLECTOR.workload));
  return toManifest([credentialsSecret(target.auth, undefined), ...objects]);
}

/** Returns the `clickhouse` exporter endpoint of `target`. */
export function exporterEndpoint(target: RemoteClickHouseTarget): string {
  const params = new URLSearchParams({ compress: 'lz4' });
  if (target.secure) {
    params.set('secure', 'true');
  }
  return `tcp://${target.host}:${target.nativePort}?${params.toString()}`;
}

function rewriteCollectorConfig(
  source: string,
  target: RemoteClickHouseTarget,
  edit: (config: CollectorConfig) => void,
): string {
  const config = parse(source) as CollectorConfig;
  Object.assign(config.exporters.clickhouse, {
    endpoint: exporterEndpoint(target),
    database: target.database,
    username: '${env:CLICKHOUSE_USERNAME}',
    password: '${env:CLICKHOUSE_PASSWORD}',
  });
  edit(config);
  return stringify(config);
}

/** Adds the {@link CLICKHOUSE_CREDENTIALS_SECRET} variables to each container of `workload`. */
function addCredentials(workload: Workload): void {
  for (const container of workload.spec.template.spec.containers) {
    container.envFrom = [
      ...(container.envFrom ?? []),
      { secretRef: { name: CLICKHOUSE_CREDENTIALS_SECRET } },
    ];
  }
}

/** Returns the credentials Secret, in `namespace` when set and otherwise in the namespace `kubectl` applies to. */
function credentialsSecret(auth: BasicAuth, namespace: string | undefined): K8sObject {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: CLICKHOUSE_CREDENTIALS_SECRET, ...(namespace ? { namespace } : {}) },
    type: 'Opaque',
    stringData: { CLICKHOUSE_USERNAME: auth.username, CLICKHOUSE_PASSWORD: auth.password },
  };
}

function objectKey(object: K8sObject): string {
  return `${object.kind}/${object.metadata.name}`;
}

function findObject<T extends K8sObject>(objects: readonly K8sObject[], key: string): T {
  const object = objects.find((candidate) => objectKey(candidate) === key);
  if (object === undefined) {
    throw new Error(`The demo manifest has no ${key}.`);
  }
  return object as T;
}

function toManifest(objects: readonly K8sObject[]): string {
  return objects.map((object) => stringify(object)).join('---\n');
}
