import { expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameDefinitionOverride } from '@noemata/frames-schema/override/frame_definition_override.ts';
import { discovered } from '@noemata/frames/shared/testing/compile_view.ts';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { ViewExpressionScalarNode } from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../testing/clickhouse_test_view_dialect.ts';

const FILES = {
  '@frames/services/index.frame.json': {
    view: {
      tables: {
        samples: {
          timeseries: {
            from: 'otel_metrics_sum',
            timestamp: 'TimeUnix',
            identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
            accumulation_start: 'StartTimeUnix',
          },
        },
      },
    },
  } satisfies FrameDefinition,
  '@frames/services/index.frame.overrides.json': {
    view: {
      tables: {
        samples: {
          timeseries: {
            with: {
              Increase: {
                counter: {
                  value: 'Value',
                  where: "MetricName = 'requests.total'",
                  temporality: 'cumulative',
                },
              },
            },
          },
        },
      },
    },
  } satisfies FrameDefinitionOverride,
};

/**
 * The scalars of `samples` in the lowered parameterized view of `services`, and a compile that
 * reads the measure.
 */
async function lowered(dialect: typeof CLICKHOUSE_TEST_VIEW_DIALECT | undefined) {
  const store = await createMemoryFrameStore(FILES, dialect === undefined ? {} : { dialect });
  const route = await store.getRouteInvocation('services');
  const increase = route.parameterized.lower().relations.get('samples')!.scalars.get('Increase');
  const compile = () =>
    renderCompiledQuery(
      new ViewCompiler(
        CLICKHOUSE_COMPILER_DRIVER,
        discovered(() => undefined),
      ).compile(
        new ViewInstanceNode(route, null, TEST_NODE_HOST),
        q.uncached.syntax.statement('SELECT Increase AS increase FROM samples'),
      ),
      clickhouseDialect,
    ).sql;
  return { increase, compile };
}

it('lowers a measure an overlay adds to the base timeseries table for the ClickHouse view dialect', async () => {
  const { increase, compile } = await lowered(CLICKHOUSE_TEST_VIEW_DIALECT);
  expect(increase).toBeInstanceOf(ViewExpressionScalarNode);
  expect(compile()).toContain("MetricName = 'requests.total'");
});

it('leaves the measure unlowered in a store built for the pass-through test view dialect', async () => {
  // A store compiles for the dialect it is built with, whatever driver
  // compiles its routes, so a test that reads a measure builds its store for
  // the database's view dialect.
  const { increase, compile } = await lowered(undefined);
  expect(increase).not.toBeInstanceOf(ViewExpressionScalarNode);
  expect(compile).toThrow();
});
