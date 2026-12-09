import type { ResourceOwner } from './installed_resources.ts';

/**
 * Why a level did not read a rollup:
 *
 * - `not_alone`: the level reads the table beside another relation, such as a
 *   join or a subquery.
 * - `inline_expression`: the level reads an expression that no name of the
 *   view table answers, such as an inline aggregate call, SQL text, a window
 *   function, or `*`. Routing such a level needs matching of inline
 *   expressions, which this build does not do.
 * - `unreadable`: the view table cannot read the rollup's recorded definition,
 *   or the rollup was installed from another definition of its declaration.
 * - `timestamp`: the level's view table has no timestamp, or another one than
 *   the rollup buckets.
 * - `ungrouped`: the level reads rows without grouping or aggregating them.
 * - `grouping_keys`: the level groups by grouping sets whose keys read a
 *   common name.
 * - `dimension`: the level reads a name outside an aggregate that no
 *   dimension stores, or that the rollup stores with another definition.
 * - `measure`: the level reads an aggregate or measure name that the rollup
 *   does not store, or stores with another definition.
 * - `rollup_filter`: the rollup keeps rows the level does not filter by, or
 *   the level's table filters by a name that no dimension stores.
 * - `output_name`: an output column of the level has the name of a column
 *   that the read of the rollup reads.
 * - `not_ready`, `retired`: the ledger state of the rollup.
 * - `grain`: the rollup's grain does not divide the level's bucket.
 * - `no_window`: the level has no time window.
 * - `window_edges`: the window contains no whole rollup bucket.
 * - `not_covered`: the rollup does not hold the whole buckets of the window at
 *   the time of the read, after its retention.
 * - `coarser`: a rollup of a coarser grain answers the level.
 * - `raw_edges`: another rollup answers the level without raw edges.
 */
export const ROLLUP_REFUSAL_CODES = [
  'not_alone',
  'inline_expression',
  'unreadable',
  'timestamp',
  'ungrouped',
  'grouping_keys',
  'dimension',
  'measure',
  'rollup_filter',
  'output_name',
  'not_ready',
  'retired',
  'grain',
  'no_window',
  'window_edges',
  'not_covered',
  'coarser',
  'raw_edges',
] as const;

export type RollupRefusalCode = (typeof ROLLUP_REFUSAL_CODES)[number];

/** Refusal code and explanation for a rollup that a level did not read. */
export interface RollupRefusal {
  code: RollupRefusalCode;
  reason: string;
}

/**
 * Which ends of a routed level's window read raw rows: `none` for a window of
 * whole rollup buckets, `start` or `end` for a window that starts or ends
 * inside a bucket, and `both` for a window that does both.
 */
export type RollupEdges = 'none' | 'start' | 'end' | 'both';

/**
 * A resource that a compiled query read or skipped:
 *
 * - `rollup`: the level read the rollup target `table` of the rollup `name`
 *   at a grain of `grainMs`, with raw rows for the window ends `edges`.
 * - `skipped_rollup`: the level did not read the rollup `name`, for the
 *   refusal's reason.
 * - `stored_column`: a scalar read the stored column `column` of `table` for
 *   the expression the column stores. `owner` is `null` for a column the
 *   ledger does not record (`InstalledColumn.owner`).
 */
export type ResourceUse =
  | {
      rollup: {
        table: string;
        name: string;
        grainMs: number;
        owner: ResourceOwner;
        edges: RollupEdges;
      };
    }
  | { skipped_rollup: { name: string } & RollupRefusal }
  | { stored_column: { table: string; column: string; owner: ResourceOwner | null } };
