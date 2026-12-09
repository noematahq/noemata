import type { ServiceKind } from '../service_kind.ts';

/**
 * The environment markers set on every Noemata-managed worker process
 * (ClickHouse, the collector, the `pnpm dev` UI server).
 *
 * Child processes inherit the parent's environment, so the markers reach the
 * whole subtree that a worker spawns, such as the vite and server
 * grandchildren under `pnpm dev`. `noemata compose kill` uses them to find an
 * orphaned tree after its `up` session has ended, although those
 * grandchildren have no Noemata entry token in their argv. See
 * `find_processes.ts` for how the processes are found.
 */
export const NOEMATA_MANAGED_ENV = 'NOEMATA_MANAGED';

/** Carries the managing project's directory, for display in `kill`. */
export const NOEMATA_MANAGED_PROJECT_ENV = 'NOEMATA_MANAGED_PROJECT';

/** Carries the worker's SIGTERM→SIGKILL budget in milliseconds, for `kill`. */
export const NOEMATA_MANAGED_STOP_TIMEOUT_ENV = 'NOEMATA_MANAGED_STOP_TIMEOUT_MS';

/** Carries the worker's service kind, so `kill` can order an owner's stop budget by stage. */
export const NOEMATA_MANAGED_SERVICE_ENV = 'NOEMATA_MANAGED_SERVICE';

/**
 * Env additions that mark a spawned worker (and its inherited subtree)
 * as Noemata-managed. Merge over `process.env` / the service's own env
 * at the spawn site.
 */
export function managedWorkerEnv(
  projectDir: string,
  service: ServiceKind,
  stopTimeoutMs: number,
): Record<string, string> {
  return {
    [NOEMATA_MANAGED_ENV]: '1',
    [NOEMATA_MANAGED_PROJECT_ENV]: projectDir,
    [NOEMATA_MANAGED_SERVICE_ENV]: service,
    [NOEMATA_MANAGED_STOP_TIMEOUT_ENV]: String(stopTimeoutMs),
  };
}
