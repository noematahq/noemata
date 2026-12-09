import type { DeploymentCollectSettings } from '@noemata/cwd/deployment/settings';
import {
  collectSchemaOwner,
  resolveCollectSchema,
  type ProjectCollectConfig,
} from '@noemata/project-config/collect/collect_config.ts';

/**
 * Returns the resolved collect settings recorded in a revision. The result
 * omits `schema.default_retention` when the owner is `collector` or the
 * project config does not set it.
 */
export function projectCollectSettings(
  collect: Pick<ProjectCollectConfig, 'schema'> | undefined,
): DeploymentCollectSettings {
  const schema = resolveCollectSchema(collect);
  const retention = 'noemata' in schema ? schema.noemata.default_retention : undefined;
  return {
    schema: {
      owner: collectSchemaOwner(schema),
      ...(retention === undefined ? {} : { default_retention: retention }),
    },
  };
}
