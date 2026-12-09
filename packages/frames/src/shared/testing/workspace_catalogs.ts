import { NO_CATALOG_PLAN } from '../catalog/catalog_planner.ts';
import type { WorkspaceCatalogs } from '../catalog/workspace_catalogs.ts';

/**
 * Returns workspace catalogs with the given listing functions. The other
 * listings are empty, `planChanges` reports no changes, and `subscribe`
 * never calls its listener.
 */
export function workspaceCatalogs(
  listings: Partial<Omit<WorkspaceCatalogs, 'subscribe'>>,
): WorkspaceCatalogs {
  return {
    listWorkflows: async () => ({ entries: [], errors: new Map() }),
    listResources: async () => ({ entries: [], errors: new Map() }),
    listConnectors: async () => ({ entries: [], errors: new Map() }),
    listSecrets: async () => ({ entries: [], errors: new Map() }),
    listTemplates: async () => ({ entries: [], errors: new Map() }),
    fileFrameOf: () => null,
    descendantRoutesOf: () => [],
    planChanges: async () => NO_CATALOG_PLAN,
    subscribe: () => () => {},
    ...listings,
  };
}
