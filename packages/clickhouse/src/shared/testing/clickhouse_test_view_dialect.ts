import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import type { ViewDialect } from '@noemata/frames/shared/view/measure/view_dialect.ts';
import { lowerMeasures } from '../db/query_compiler/lower_measures.ts';
import { clickhousePendingTables } from '../db/tables/pending_table_dialect.ts';

/**
 * The ClickHouse view dialect over the test dialect, whose pinned settings
 * shared-package tests parse with: what a ClickHouse test builds a fixture
 * view or a fixture store for, so the view's measures lower as the driver
 * lowers them.
 */
export const CLICKHOUSE_TEST_VIEW_DIALECT: ViewDialect = {
  query: TEST_VIEW_DIALECT.query,
  measures: lowerMeasures,
  pendingTables: clickhousePendingTables,
};
