import type { ResourceUse, RollupEdges } from '@noemata/db/resources/resource_use.ts';
import { resourcePageHref } from './usage_page_href.ts';

/** A rollup or stored column read by a query. */
export interface ResourceRead {
  kind: 'rollup' | 'stored_column';
  /** The rollup name or the stored column's name. */
  name: string;
  /** The physical table the query read the resource of. */
  table: string;
  /** The grain and raw-row window edges for a rollup; `null` for a stored column. */
  detail: string | null;
  /** The declaration ref, `<workspace path>#<key>`, or `null` when the ledger has no ref. */
  declaration: string | null;
  /** The declaration's resource page; `null` without a declaration. */
  href: string | null;
}

/** A rollup that a query level did not read, with the refusal code and reason. */
export interface ResourceSkip {
  name: string;
  code: string;
  reason: string;
}

/** The reads and skips of {@link queryResources}. */
export interface QueryResources {
  reads: ResourceRead[];
  skipped: ResourceSkip[];
}

const EDGES: Record<RollupEdges, string | null> = {
  none: null,
  start: 'raw rows at the window start',
  end: 'raw rows at the window end',
  both: 'raw rows at both window ends',
};

/** Grain units, largest first, with their length in milliseconds. */
const GRAIN_UNITS: readonly [suffix: string, ms: number][] = [
  ['d', 86_400_000],
  ['h', 3_600_000],
  ['m', 60_000],
  ['s', 1_000],
];

/** Formats a grain using the largest unit that divides its length, such as `5m` for 300,000 ms. */
function formatGrain(ms: number): string {
  for (const [suffix, unit] of GRAIN_UNITS) {
    if (ms >= unit && ms % unit === 0) {
      return `${ms / unit}${suffix}`;
    }
  }
  return `${ms}ms`;
}

/**
 * Splits a query's resource uses (`RunQuery.resources`) into the rollups and
 * stored columns it read and the rollups it skipped, each in recorded order.
 * A rollup read names its grain and the window ends that read raw rows.
 */
export function queryResources(uses: readonly ResourceUse[]): QueryResources {
  const reads: ResourceRead[] = [];
  const skipped: ResourceSkip[] = [];
  for (const use of uses) {
    if ('rollup' in use) {
      const { name, table, grainMs, owner, edges } = use.rollup;
      reads.push({
        kind: 'rollup',
        name,
        table,
        detail: [`${formatGrain(grainMs)} grain`, EDGES[edges]]
          .filter((part) => part !== null)
          .join(', '),
        declaration: owner.declaration,
        href: resourcePageHref(owner.frame_id, owner.declaration),
      });
    } else if ('stored_column' in use) {
      const { column, table, owner } = use.stored_column;
      reads.push({
        kind: 'stored_column',
        name: column,
        table,
        detail: null,
        declaration: owner?.declaration ?? null,
        href: owner === null ? null : resourcePageHref(owner.frame_id, owner.declaration),
      });
    } else {
      const { name, code, reason } = use.skipped_rollup;
      skipped.push({ name, code, reason });
    }
  }
  return { reads, skipped };
}
