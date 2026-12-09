import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { ProjectDBConfig } from '@noemata/project-config/project_config.ts';
import { integrationDatabaseSelection } from './database_selection.ts';
import { selectableIntegrations } from './enabled.ts';
import { loadIntegrations } from './load_integrations.ts';
import type { LoadedIntegration } from './loaded_integration.ts';
import { probeIntegration } from './run_integration.ts';

/**
 * The integrations the wizard may offer whose software is present on this
 * host. Probes run concurrently and never prompt, so this is safe for agents
 * and scripts. `db`, when given, lets a probe that consults the database find
 * it at the worktree port offset `portOffset`.
 */
export async function probeSelectableIntegrations(
  workspaceDir: string,
  db: ProjectDBConfig | undefined,
  portOffset: number,
): Promise<LoadedIntegration[]> {
  const project = {
    workspaceDir,
    logger: SILENT_LOGGER,
    database: db ? integrationDatabaseSelection(db, portOffset) : undefined,
  };
  const probed = await Promise.all(
    selectableIntegrations(await loadIntegrations()).map(async (integration) => ({
      integration,
      probe: await probeIntegration(integration, project),
    })),
  );
  return probed.filter(({ probe }) => probe.available).map(({ integration }) => integration);
}
