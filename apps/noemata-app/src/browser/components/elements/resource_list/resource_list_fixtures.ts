import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import {
  DISABLED_COLUMN,
  DISABLED_ROLLUP,
  ENABLED_COLUMN,
  ENABLED_PROJECTION,
  ENABLED_ROLLUP,
  PENDING_ROLLUP,
} from '../resource_detail/resource_detail_fixtures.ts';

/**
 * Six declared resources: installed and disabled stored columns and rollups,
 * an enabled rollup without installed objects, and a projection.
 */
export const DECLARED_RESOURCES: ResourceCatalogRow[] = [
  ENABLED_COLUMN,
  DISABLED_COLUMN,
  ENABLED_ROLLUP,
  DISABLED_ROLLUP,
  PENDING_ROLLUP,
  ENABLED_PROJECTION,
];
