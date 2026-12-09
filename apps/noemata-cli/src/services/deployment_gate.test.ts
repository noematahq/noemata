import { expect, it } from 'vitest';
import type { CollectSchemaOwner } from '@noemata/cwd/deployment/settings';
import { collectorTableWarnings, deploymentDependentService } from './deployment_gate.ts';
import { SERVICE_KINDS, type ServiceKind } from './service_kind.ts';

/** Returns the service start order, with `prepare` before services that require a ready deployment. */
function startOrder(schemaOwner: CollectSchemaOwner, running: ServiceKind[] = []): string[] {
  return SERVICE_KINDS.flatMap((service) => {
    const alreadyRunning = running.includes(service);
    const step = alreadyRunning ? `${service} (running)` : service;
    return deploymentDependentService(service, { schemaOwner, alreadyRunning }) === null
      ? [step]
      : ['prepare', step];
  });
}

it('prepares the deployment before the collector only when Noemata owns the schema', () => {
  expect({
    noemata: startOrder('noemata'),
    collector: startOrder('collector'),
  }).toEqual({
    noemata: ['clickhouse', 'prepare', 'collector', 'prepare', 'noemata'],
    collector: ['clickhouse', 'collector', 'prepare', 'noemata'],
  });
});

it('does not wait for the deployment on behalf of a collector that is already running', () => {
  expect(startOrder('noemata', ['clickhouse', 'collector'])).toEqual([
    'clickhouse (running)',
    'collector (running)',
    'prepare',
    'noemata',
  ]);
});

it('warns when the deployment owns the tables but cannot create them or configure the collector', () => {
  const db = { clickhouse: { binary: {} } };
  const fs = { local: {} };
  const binary = { collector: { binary: {} } };
  const external = { collector: { external: { hosts: 'http://collector:4318' } } };
  const count = (config: Parameters<typeof collectorTableWarnings>[0]): number =>
    collectorTableWarnings(config, ['clickhouse', 'collector', 'noemata']).length;
  expect({
    binary: count({ collect: binary, db, fs }),
    binary_without_fs: collectorTableWarnings({ collect: binary, db }, ['collector']),
    binary_owned_by_collector: count({ collect: { ...binary, schema: { collector: {} } }, db }),
    external: count({ collect: external, db, fs }),
    external_owned_by_collector: count({
      collect: { ...external, schema: { collector: {} } },
      db,
      fs,
    }),
    external_owned_by_noemata: collectorTableWarnings(
      { collect: { ...external, schema: { noemata: {} } }, db, fs },
      ['clickhouse', 'noemata'],
    ),
  }).toEqual({
    binary: 0,
    binary_without_fs: [
      'The deployment owns the collector\'s tables (`collect.schema`), but this project has no `fs` setting and publishes no revision. Nothing creates the tables the collector writes. Set `fs`, or set `collect.schema` to `{ "collector": {} }` to let the collector create the tables.',
    ],
    binary_owned_by_collector: 0,
    external: 1,
    external_owned_by_collector: 0,
    external_owned_by_noemata: [
      "The deployment owns the collector's tables (`collect.schema` defaults to `noemata`), and this project uses an external collector whose config Noemata does not write. Set `create_schema: false` in that collector's ClickHouse exporter, and start or restart the collector after the first publication.",
    ],
  });
});
