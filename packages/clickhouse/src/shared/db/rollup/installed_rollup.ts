import type { InstalledRollup, ResourceOwner } from '@noemata/db/resources/installed_resources.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import type { ClickHouseRollupShape } from './rollup_shape.ts';

/** What discovery reads from the ledger and the catalog for an installed rollup. */
export interface InstalledRollupFields {
  /** The declaring variant, as `<path>#<entry>/<variant>`, and its host frame. */
  owner: ResourceOwner;
  /** The shape of the finer variant a cascade is filled from, or `null` for a rollup of source rows. */
  finer: ClickHouseRollupShape | null;
  /** The backfilled range joined with what the materialized view writes, or `null` before the backfill. */
  covered: { fromMs: number; toMs: number } | null;
  ready: boolean;
  /** The target columns whose types are `Nullable`. */
  nullableColumns: ReadonlySet<string>;
}

/**
 * The installed rollup that discovery reports for `shape` once the installer
 * has created its target: the 8-character hash prefixes that
 * `discoverClickHouseResources` reads from the ledger, and the shape's
 * dimensions, measures, retention and recorded definition.
 */
export function installedRollupOf(
  shape: ClickHouseRollupShape,
  fields: InstalledRollupFields,
): InstalledRollup {
  return {
    table: shape.target,
    name: shape.stable,
    hash: shape.hash.slice(0, 8),
    grainMs: shape.grainMs,
    nullableColumns: fields.nullableColumns,
    dimensions: shape.dimensions.map(({ name, expression }) => ({ name, expression })),
    measures: new Set(shape.measures.keys()),
    from: fields.finer === null ? null : fields.finer.hash.slice(0, 8),
    ready: fields.ready,
    retired: false,
    covered: fields.covered,
    retentionMs: shape.retention === undefined ? null : intervalToMs(shape.retention),
    definition: shape.definition,
    owner: fields.owner,
  };
}
