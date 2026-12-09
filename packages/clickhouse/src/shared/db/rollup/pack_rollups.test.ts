import { expect, it } from 'vitest';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { enablingOverrides, packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../testing/clickhouse_test_view_dialect.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';

const PACK = packFiles();

const STORE_RESOURCES: ResourceChecks = {
  deployment: 'noemata',
  dialect: clickhouseViewDialect,
  supports: () => ({ ok: true }),
  projectionItem,
  columnType: clickhouseColumnType,
  columnCodec: clickhouseColumnCodec,
  indexType: clickhouseIndexType,
};

it('derives a rollup shape for each rollup of every pack', async () => {
  const fixture = await createFrameFixture({ ...PACK, ...enablingOverrides(PACK) });
  const store = fixture.store({
    dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
    resources: STORE_RESOURCES,
  });

  const { tables, views, errors } = await store.resourceDeclarations();
  const declarations = new Map(
    [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
  );
  const shapes = clickhouseRollupShapes(
    { deployment: 'noemata', tables: views, declarations },
    null,
  );

  expect({
    errors: [...errors.values()].flat().map((error) => error.message),
    refused: Object.fromEntries(
      [...shapes].flatMap(([name, shape]) => ('refused' in shape ? [[name, shape.refused]] : [])),
    ),
  }).toEqual({ errors: [], refused: {} });
  expect(shapes.size).toBeGreaterThan(0);
});
