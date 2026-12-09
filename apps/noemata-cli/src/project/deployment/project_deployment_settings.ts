import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  DEPLOYMENT_SETTINGS_PATH,
  deploymentSettingsFile,
  type DeploymentSettings,
} from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { projectCollectSettings } from '@noemata/deployment/settings/project_collect_settings.ts';
import { projectDBSettings } from '@noemata/deployment/settings/project_db_settings.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { resolveProjectIntegrations } from '../../init/integration_contributions.ts';
import type { LoadedIntegration } from '../../integrations/loaded_integration.ts';
import { parseRevisionSettings } from '../../integrations/settings.ts';
import { deriveClickHouseCluster } from '../db/derive_clickhouse_db.ts';

/**
 * Returns the settings a publication records from `config`, for the project's
 * `enabled` integrations, as `resolveProjectIntegrations` resolves them. Each
 * integration contributes the configured keys that its manifest lists in
 * `revision_settings`. Throws `IntegrationSettingsError` when the entry of
 * such an integration fails its settings schema.
 */
export function projectSettingsOf(
  config: ProjectConfig,
  enabled: readonly LoadedIntegration[],
): DeploymentSettings {
  const installed = config.integrations?.installed;
  return {
    db: projectDBSettings(config.db === undefined ? undefined : deriveClickHouseCluster(config.db)),
    collect: projectCollectSettings(config.collect),
    integrations: Object.fromEntries(
      enabled
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .flatMap((integration) => {
          const settings = parseRevisionSettings(integration, installed);
          return Object.keys(settings).length === 0 ? [] : [[integration.id, settings]];
        }),
    ),
  };
}

/**
 * Resolves the project's enabled integrations and returns
 * {@link projectSettingsOf} for them. An integration whose package fails to
 * load contributes no settings.
 */
export async function projectSettings(project: {
  dir: string;
  config: ProjectConfig;
}): Promise<DeploymentSettings> {
  const { enabled } = await resolveProjectIntegrations(project);
  return projectSettingsOf(project.config, enabled);
}

/**
 * Writes {@link projectSettingsOf} to the project's `.settings.json`, which
 * drafts on disk serve and publications record. Leaves the file untouched when
 * its contents are current. Returns whether the file changed.
 */
export function writeProjectSettingsFile(
  project: { dir: string; config: ProjectConfig },
  enabled: readonly LoadedIntegration[],
): Promise<boolean> {
  return writeSettingsFile(project.dir, projectSettingsOf(project.config, enabled));
}

/**
 * Whether the project's `.settings.json` holds {@link projectSettingsOf} for
 * the `enabled` integrations. A missing file is not current.
 */
export async function isProjectSettingsFileCurrent(
  project: { dir: string; config: ProjectConfig },
  enabled: readonly LoadedIntegration[],
): Promise<boolean> {
  const file = deploymentSettingsFile(projectSettingsOf(project.config, enabled));
  return (await readSettingsFile(project.dir)) === textContents(file.contents);
}

async function writeSettingsFile(dir: string, settings: DeploymentSettings): Promise<boolean> {
  const file = deploymentSettingsFile(settings);
  const contents = textContents(file.contents);
  if ((await readSettingsFile(dir)) === contents) {
    return false;
  }
  await fsp.writeFile(path.join(dir, file.path), contents);
  return true;
}

/** The text of the project's `.settings.json`, or `null` when the file does not exist. */
function readSettingsFile(dir: string): Promise<string | null> {
  return fsp
    .readFile(path.join(dir, DEPLOYMENT_SETTINGS_PATH), 'utf-8')
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
}
