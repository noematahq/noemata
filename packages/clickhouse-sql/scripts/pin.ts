/**
 * Default ClickHouse version shipped with managed installations and demos,
 * used to generate artifacts and verify the SQL parser. `pnpm all` syncs
 * those defaults from this pin. The minimum supported version is maintained
 * independently in `packages/docs/content/docs/connect-data/connect-a-database.md`.
 * The chDB version is pinned separately in `pnpm-workspace.yaml`.
 *
 * To update this version, regenerate artifacts and the corpus, then rerun the
 * package gates.
 *
 * @module
 */

/** The git tag in the ClickHouse repository. */
export const CLICKHOUSE_REF = 'v26.10.2.103-stable';

/** The version string a server of that tag reports. */
export const CLICKHOUSE_VERSION = '26.10.2.103';
