import { expect, it } from 'vitest';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { enablingOverrides, packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../testing/clickhouse_test_view_dialect.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';

it('names each pack rollup target by its content hash', async () => {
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
  const { tables, views } = await store.resourceDeclarations();
  const declarations = new Map(
    [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
  );
  const shapes = clickhouseRollupShapes(
    { deployment: 'noemata', tables: views, declarations },
    null,
  );
  expect(
    Object.fromEntries(
      [...shapes]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, shape]) => [name, 'refused' in shape ? shape.refused : shape.shape.target]),
    ),
  ).toMatchSnapshot();
});
