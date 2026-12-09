import type { InstalledIntegration, InstalledIntegrations } from './context.ts';

/** An `InstalledIntegrations` view over a fixed list, in the list's order. */
export function installedIntegrationsOf(entries: InstalledIntegration[]): InstalledIntegrations {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return {
    ids: entries.map((entry) => entry.id),
    get: (id) => byId.get(id),
  };
}
