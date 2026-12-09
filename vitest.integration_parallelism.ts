/**
 * Sets `NOEMATA_CHDB_MAX_THREADS` to 1 before Vitest starts the integration
 * workers, unless the environment already sets it. The run uses 75% of the
 * cores as workers, so one query thread per worker keeps the chDB threads of
 * all workers at about one per core. chDB's default is one thread per core in
 * every worker. `integration_test_run.mts` sets a higher value when it selects
 * fewer test files than there are cores.
 */
export default function setup(): void {
  process.env.NOEMATA_CHDB_MAX_THREADS ??= '1';
}
