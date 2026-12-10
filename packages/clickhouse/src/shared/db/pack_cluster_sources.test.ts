import { expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { DEPLOYMENT_SETTINGS_PATH, deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../testing/clickhouse_test_view_dialect.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';

/** Compiles a count over `table` in `@clickhouse` with the given cluster setting. */
function compiledCount(table: string, cluster: string | null) {
  return compiled(`SELECT count() FROM ${table}`, cluster);
}

/** Compiles `sql` in `@clickhouse` with the given cluster setting. */
async function compiled(sql: string, cluster: string | null) {
  const fixture = await createFrameFixture({
    ...packFiles(),
    [DEPLOYMENT_SETTINGS_PATH]: textContents(
      deploymentSettingsFile({
        db: { clickhouse: { cluster } },
        collect: { schema: { owner: 'noemata' } },
        integrations: {},
      }).contents,
    ),
  });
  const store = fixture.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  try {
    const instance = new ViewInstanceNode(
      await store.getRouteInvocation('@clickhouse'),
      null,
      TEST_NODE_HOST,
    );
    return renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(instance, q.uncached.syntax.statement(sql), {
        timerange: { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) },
      }),
      clickhouseDialect,
    );
  } finally {
    store.dispose();
  }
}

it.each([
  ['queries', "merge('system', '^query_log(_[0-9]+)?$')"],
  ['part_events', "merge('system', '^part_log(_[0-9]+)?$')"],
  ['host_metrics', "merge('system', '^asynchronous_metric_log(_[0-9]+)?$')"],
])(
  'compiles a count over @clickhouse %s that reads every replica only when a cluster is set',
  async (table, source) => {
    const [clustered, local] = await Promise.all([
      compiledCount(table, 'default'),
      compiledCount(table, null),
    ]);
    expect({
      clustered: {
        reads: clustered.sql.includes(`FROM clusterAllReplicas(_cluster_name, ${source}) WHERE`),
        cluster: clustered.parameters?._cluster_name,
      },
      local: {
        reads: local.sql.includes(`FROM ${source} WHERE`),
        cluster: local.parameters?._cluster_name,
      },
    }).toEqual({
      clustered: { reads: true, cluster: 'default' },
      local: { reads: true, cluster: undefined },
    });
  },
);

it.each([
  ['default', "clusterAllReplicas(_cluster_name, merge('system', '^metric_log(_[0-9]+)?$'))"],
  [null, "merge('system', '^metric_log(_[0-9]+)?$')"],
])(
  'compiles the metric log with a selector for the required column and cluster %s',
  async (cluster, source) => {
    const { sql } = await compiled('SELECT ProcessCpuSeconds FROM server_metrics', cluster);
    expect({
      reads: sql.includes(`FROM ${source})`),
      selectors: sql.match(/COLUMNS\('[^']*'\)/g),
    }).toEqual({
      reads: true,
      selectors: ["COLUMNS('^(ProfileEvent_OSCPUVirtualTimeMicroseconds)$')"],
    });
  },
);
