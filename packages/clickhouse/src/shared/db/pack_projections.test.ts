import { expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { enablingOverrides, packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../testing/clickhouse_test_view_dialect.ts';
import { clickhouseColumnType } from './clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from './clickhouse_table_syntax.ts';
import {
  clickhouseResourceSupport,
  planClickHouseResources,
  projectionItem,
  storedColumnType,
  untypedStoredColumns,
} from './clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

it('plans every pack projection over the stored columns of its view table chain', async () => {
  const files = packFiles();
  const fixture = await createFrameFixture({ ...files, ...enablingOverrides(files) });
  const store = fixture.store({
    dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
    resources: {
      deployment: 'noemata',
      dialect: clickhouseViewDialect,
      supports: () => ({ ok: true }),
      projectionItem,
      columnType: clickhouseColumnType,
      columnCodec: clickhouseColumnCodec,
      indexType: clickhouseIndexType,
    },
  });
  const { tables, views, errors } = await store.resourceDeclarations();
  const all = [...tables.values()].flat();
  const context = {
    tables: views,
    declarations: new Map(all.map((declaration) => [declaration.name, declaration])),
    deployment: 'noemata',
  };
  const refused = all.flatMap((declaration) => {
    if ('rollup' in declaration.resource) {
      return [];
    }
    const support = clickhouseResourceSupport(declaration, context);
    return support.ok ? [] : [`${declaration.name}: ${support.reason}`];
  });

  // The installer asks the database for each stored column's type; a String type names every column alike.
  const typed = (list: readonly DeclaredResource[]): DeclaredResource[] => {
    const untyped = new Map(
      untypedStoredColumns(list, context).map(({ declaration, stored }) => [
        declaration.name,
        storedColumnType(clickhouseDialect.render(stored).sql, 'String'),
      ]),
    );
    return list.map((declaration) => {
      const type = untyped.get(declaration.name);
      return type === undefined || !('column' in declaration.resource)
        ? declaration
        : { ...declaration, resource: { column: { ...declaration.resource.column, type } } };
    });
  };
  const projections = Object.fromEntries(
    [...tables]
      .filter(([, list]) => list.some(({ resource }) => 'projection' in resource))
      .map(([table, list]) => {
        const accelerators = typed(list.filter(({ resource }) => !('rollup' in resource)));
        const { steps } = planClickHouseResources(table, accelerators, NO_INSTALLED_RESOURCES, {
          ...context,
          nowMs: 0,
          database: 'default',
          stableViews: new Map(),
          targetComments: new Map(),
          columnComments: new Map(),
        });
        return [
          table,
          steps.flatMap((step) =>
            'metadata' in step && step.metadata.sql.includes('ADD PROJECTION')
              ? [`${step.resource}: ${step.metadata.sql}`]
              : [],
          ),
        ];
      }),
  );

  expect({
    errors: [...errors.values()].flat().map((error) => error.message),
    refused,
  }).toEqual({ errors: [], refused: [] });
  expect(projections).toMatchSnapshot();
});
