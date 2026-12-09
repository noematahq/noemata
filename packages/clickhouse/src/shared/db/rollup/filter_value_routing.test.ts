import { expect, it } from 'vitest';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { outcome, PACK_OCCURRENCE_END, PackRouting } from '../../testing/pack_routing.ts';

const FRAME = {
  '@frames/views/samples.frame.json': {
    view: {
      tables: {
        data: {
          timeseries: {
            from: 'samples',
            timestamp: 'Time',
            identity: ['Host'],
            with: {
              Count: {
                counter: { value: 'Value', temporality: 'delta' as const, nullable: false },
              },
            },
          },
        },
      },
    },
  },
};

/** A rollup of the counter that keeps the rows of the host `a`. */
const HOST_A = {
  '@frames/views/samples/acceleration.resources.json': {
    resources: {
      host_a: {
        enabled: true,
        rollup: {
          from: 'data',
          dimensions: ['Host'],
          measures: ['Count'],
          where: "Host = 'a'",
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  },
};

const QUERY = 'SELECT Host, Count FROM data GROUP BY Host ORDER BY Host';

/** The compile of {@link QUERY} under a page filter on `Host`, with the rollups of `files` installed. */
async function planner(files: Record<string, object>) {
  const routing = await PackRouting.create(files);
  const invocation = await routing.store.resolveResourceInvocation('views/samples');
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const plan = (host: string) => {
    const compiled = routing.compiler.compileStatement(
      instance,
      dialect.parseOrThrow(q.uncached, QUERY),
      {
        timerange: { start: PACK_OCCURRENCE_END - 3_600_000, end: PACK_OCCURRENCE_END },
        filters: [{ expression: `Host = '${host}'` }],
      },
    );
    return {
      sql: renderCompiledQuery(compiled, dialect).sql,
      read: outcome(compiled.resources.uses),
    };
  };
  return { routing, plan };
}

it('compiles one SQL text for the values of a filter when no rollup is installed', async () => {
  const { routing, plan } = await planner(FRAME);
  using _ = routing;
  const [a, b] = [plan('a'), plan('b')];
  expect({ same: a.sql === b.sql, reads: [a.read, b.read] }).toEqual({
    same: true,
    reads: ['no rollup', 'no rollup'],
  });
});

/**
 * A page filter compiles its value as a parameter, so its conjunct is not the
 * stored `where` of the rollup by structural key, and the level reads raw rows
 * for every value. The previous matcher read the rollup for `a`; flip the
 * expectation to `a` reading `host_a` once a filter value takes part in the
 * stored `where` check.
 */
it('reads raw rows for each value of a page filter that the rollup keeps one value of', async () => {
  const { routing, plan } = await planner({ ...FRAME, ...HOST_A });
  using _ = routing;
  const [a, b] = [plan('a'), plan('b')];
  const refused =
    "rollup_filter host_a_1m_46c28c: @frames/views/samples/acceleration.resources.json#host_a keeps the rows where Host = 'a'; the level does not filter by that condition";
  expect({ same: a.sql === b.sql, reads: [a.read, b.read] }).toEqual({
    same: true,
    reads: [refused, refused],
  });
});
