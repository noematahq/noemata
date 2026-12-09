import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import yaml from 'yaml';
import { EXPORTER_TABLES } from './exporter_tables.ts';
import { type K8sObject, parseManifest, readObject } from './manifests.ts';
import { DEMO_PROFILE_NAMES } from './profiles.ts';
import { renderedShopManifest } from './shop_files.ts';

type ConfigMap = K8sObject & { data: Record<string, string> };
type Workload = K8sObject & {
  spec: { template: { spec: { initContainers: { name: string; command: string[] }[] } } };
};

/** Returns the ClickHouse exporter's table creation and TTL settings. */
function schemaSettings(config: string): { create_schema: unknown; ttl: unknown } {
  const { exporters } = yaml.parse(config) as {
    exporters: { clickhouse: { create_schema?: unknown; ttl?: unknown } };
  };
  return {
    create_schema: exporters.clickhouse.create_schema ?? null,
    ttl: exporters.clickhouse.ttl ?? null,
  };
}

it('creates no table and sets no TTL from a ClickHouse exporter', async () => {
  const [platform, ...shops] = await Promise.all([
    readObject<ConfigMap>('base/collector.yaml', 'ConfigMap', 'otel-collector-config').then(
      (configMap) => schemaSettings(configMap.data['config.yaml']!),
    ),
    ...DEMO_PROFILE_NAMES.map(async (profile) => {
      const configMap = parseManifest(await readFile(renderedShopManifest(profile), 'utf8')).find(
        (object) => object.kind === 'ConfigMap' && object.metadata.name === 'otel-collector-agent',
      ) as ConfigMap;
      return schemaSettings(configMap.data.relay!);
    }),
  ]);

  const insertsOnly = { create_schema: false, ttl: null };
  expect({ platform, shops }).toEqual({
    platform: insertsOnly,
    shops: DEMO_PROFILE_NAMES.map(() => insertsOnly),
  });
});

it('starts the platform collector after every table its exporter writes exists', async () => {
  const deployment = await readObject<Workload>(
    'base/collector.yaml',
    'Deployment',
    'otel-collector',
  );
  const [wait] = deployment.spec.template.spec.initContainers;
  const script = wait!.command.at(-1)!;

  expect({
    container: wait!.name,
    tables: /for table in ([^;]+); do/.exec(script)?.[1]?.split(' '),
    check: /--query "([^"]+)"/.exec(script)?.[1],
  }).toEqual({
    container: 'wait-for-clickhouse',
    tables: [...EXPORTER_TABLES],
    check: 'EXISTS TABLE default.$table',
  });
});
