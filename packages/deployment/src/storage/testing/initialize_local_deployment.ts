import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { createDBChannels } from '../../client/create_db_channels.ts';
import { openStandingDeployment } from '../open_standing_deployment.ts';
import { projectCollectSettings } from '../../settings/project_collect_settings.ts';
import { projectDBSettings } from '../../settings/project_db_settings.ts';

/**
 * Publishes a first revision of the `fs.local` deployment that a server with
 * `config` serves for `projectDir`, as `noemata init` does. Its revision
 * contains the database settings projected from `config` and no integration
 * settings. The server therefore starts without a settings warning. The
 * deployment uses the server's own channels, so it publishes the head to the
 * coordinator the server reads.
 */
export async function initializeLocalDeployment(options: {
  config: SingleTenantAppConfig;
  projectDir: string;
  logger: Logger;
  signal: AbortSignal;
}): Promise<void> {
  const { config, projectDir, signal } = options;
  const channels = createDBChannels({ config, logger: options.logger });
  try {
    const { history } = await openStandingDeployment({ config, projectDir, channels, signal });
    await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(signal),
        content: [
          deploymentSettingsFile({
            db: projectDBSettings(config.db.clickhouse.cluster),
            collect: projectCollectSettings(undefined),
            integrations: {},
          }),
        ],
        author: { name: 'test' },
        message: 'Initial revision',
        noemataVersion: null,
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      signal,
    );
  } finally {
    await channels.close();
  }
}
