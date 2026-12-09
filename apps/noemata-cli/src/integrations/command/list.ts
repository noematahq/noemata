import type { Project } from '@noemata/project-config/project_config.ts';
import { resolveProjectIntegrations } from '../../init/integration_contributions.ts';

/** One line per integration the project can see. */
export interface IntegrationListing {
  id: string;
  name: string;
  /** `shipped`, or `<package>@<version>` for one installed from npm. */
  source: string;
  /** `enabled`, `available` (shipped but not enabled), or `skipped: <reason>`. */
  status: string;
}

/**
 * Every integration the project can see: the shipped ones with whether the
 * project enables them, the packages it installed, and the ids that did not
 * load with the reason.
 */
export async function listIntegrations(project: Project): Promise<IntegrationListing[]> {
  const { integrations, enabled, problems } = await resolveProjectIntegrations(project);
  const enabledIds = new Set(enabled.map((integration) => integration.id));
  const listed = integrations
    .filter((integration) => !integration.manifest.hidden || enabledIds.has(integration.id))
    .map((integration) => ({
      id: integration.id,
      name: integration.manifest.name,
      source:
        integration.source === 'vendored'
          ? 'shipped'
          : `${integration.packageName}@${integration.version}`,
      status: enabledIds.has(integration.id) ? 'enabled' : 'available',
    }));
  const skipped = problems.map((problem) => ({
    id: problem.id,
    name: problem.id,
    source: 'package',
    status: `skipped: ${problem.reason}`,
  }));
  return [...listed, ...skipped].sort((a, b) => a.id.localeCompare(b.id));
}

/** Render the listing as aligned columns. */
export function formatIntegrationListing(listing: IntegrationListing[]): string {
  const width = (key: 'id' | 'source') => Math.max(...listing.map((entry) => entry[key].length));
  return listing
    .map(
      (entry) =>
        `${entry.id.padEnd(width('id'))}  ${entry.source.padEnd(width('source'))}  ${entry.status}`,
    )
    .join('\n');
}
