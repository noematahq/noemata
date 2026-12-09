import { join } from 'node:path';

/** Default directory for local coordinator state. */
export const DEFAULT_LOCAL_COORDINATION_PATH = '.data/coordination';

/**
 * Returns the SQLite directory for `deployment` under `base`. The deployment
 * name matches the KeeperMap table's scope. The server and CLI resolve the
 * same directory for a deployment.
 */
export function localCoordinationDirectory(base: string, deployment: string): string {
  return join(base, deployment);
}
