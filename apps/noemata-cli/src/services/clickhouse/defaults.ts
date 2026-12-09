/**
 * Pinned default version installed when `noemata.json` does not set
 * `db.clickhouse.binary.version` (or `.docker.tag`). Used by start-time
 * install, binary provisioning, and the wizard's confirm summary. Users
 * override it by editing `noemata.json`.
 *
 * Generated: `sync:ch-pins` in `pnpm all` rewrites it to the exact version in
 * `packages/clickhouse-sql/scripts/pin.ts`, the version the Docker images and
 * the SQL function catalogue use. Bump `pin.ts`, not this value.
 */
export const DEFAULT_CLICKHOUSE_VERSION = '26.10.2.103';
