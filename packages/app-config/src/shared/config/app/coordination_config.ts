import { ts } from '@noemata/tinyschema';

/**
 * Cross-process coordination backend for work dispatched exactly once per key
 * — workflow occurrence claims, run leases, and the file store's create-only
 * writes. External variant:
 * - `local` (default) — SQLite-backed coordination shared by processes on one
 *   machine. Claims, leases, deployment heads and workflow current records
 *   persist under `path`, which defaults to `.data/coordination` in the server's
 *   working directory; `noemata compose up` sets it to the project's state directory.
 * - `clickhouse_keeper` — the KeeperMap table engine over ClickHouse Keeper:
 *   linearizable coordination shared by every instance of a deployment,
 *   reached through the existing ClickHouse connection. Requires Keeper on
 *   the server. The coordination statements run as the database instance
 *   identity (`db.clickhouse.instance_identity`). A server with `fs.local` refuses this
 *   backend, because `fs.local` keeps its coordination on disk.
 */
export type CoordinationConfig = { local: { path?: string } } | { clickhouse_keeper: {} };

export const coordinationConfigSchema = ts.exact<CoordinationConfig>()(
  ts.oneOf([
    ts.robject({
      local: ts.object({ path: ts.string() }, { required: [], additionalProperties: false }),
    }),
    ts.robject({ clickhouse_keeper: ts.object({}, { additionalProperties: false }) }),
  ]),
);
