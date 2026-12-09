import { expect, it } from 'vitest';
import { DEPLOYMENT_SETTINGS_PATH, deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packFiles } from '../testing/pack_files.ts';

/** `clusterAllReplicas(_cluster_name, <source>)` as a structured table function. */
const onEveryReplica = (source: string) => ({
  table_function: { name: 'clusterAllReplicas', arguments: ['_cluster_name', source] },
});

/** Returns the pack files with the given `db.clickhouse.cluster` setting. */
const filesWith = (cluster: string | null) => ({
  ...packFiles(),
  [DEPLOYMENT_SETTINGS_PATH]: textContents(
    deploymentSettingsFile({
      db: { clickhouse: { cluster } },
      collect: { schema: { owner: 'noemata' } },
      integrations: {},
    }).contents,
  ),
});

it('reads the @clickhouse history logs on every replica only when a cluster is set', async () => {
  const relations = await Promise.all(
    ['default', null].map(async (cluster) => {
      const store = (await createFrameFixture(filesWith(cluster))).store();
      try {
        const view = await store.getViewNode('@clickhouse/views/queries');
        return view.relations.get('queries')!.relation;
      } finally {
        store.dispose();
      }
    }),
  );
  expect(relations).toEqual([
    { query: { from: onEveryReplica("merge('system', '^query_log(_[0-9]+)?$')") } },
    { query: { from: "merge('system', '^query_log(_[0-9]+)?$')" } },
  ]);
});

it('reads @clickhouse per-host state with FQDN() on each server only when a cluster is set', async () => {
  const relations = await Promise.all(
    ['default', null].map(async (cluster) => {
      const store = (await createFrameFixture(filesWith(cluster))).store();
      try {
        const view = await store.getViewNode('@clickhouse/views/parts');
        return view.relations.get('host_parts')!.relation;
      } finally {
        store.dispose();
      }
    }),
  );
  const select = ['*', { as: { host: 'FQDN()' } }];
  expect(relations).toEqual([
    { query: { from: onEveryReplica('system.parts'), select } },
    { query: { from: 'system.parts', select } },
  ]);
});
